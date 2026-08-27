import type { Context } from 'hono';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { impersonationEvents, sessions, users } from '../db/schema/index.js';
import type { Session, User } from '../db/schema/index.js';
import { HttpError } from '../lib/errors.js';
import { IMPERSONATION_TTL_SECONDS } from '../lib/cookies.js';
import { publicUser } from '../lib/user.js';
import type { PublicUser } from '../lib/user.js';
import { createSession } from './session.js';

/** Best-effort request provenance for the audit row. Never used for authorization. */
function requestOrigin(c: Context): { ipAddress: string | null; userAgent: string | null } {
  const ip =
    c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? null;
  return { ipAddress: ip, userAgent: c.req.header('user-agent') ?? null };
}

/**
 * Start impersonating `targetUserId`.
 *
 * The mechanic is a **cookie swap**: the actor's own session row is deleted and a new
 * one is minted for the target, tagged with `impersonatedBy`. That means every route
 * behind `requireAuth` sees the target as `c.var.user` with no special-casing, which is
 * the whole point, the impersonated experience is the real one.
 *
 * Only the actor's *current* session is destroyed, so their other devices stay signed
 * in as themselves.
 */
export async function startImpersonation(
  c: Context,
  actor: User,
  actorSession: Session,
  targetUserId: string,
  reason: string | undefined,
): Promise<PublicUser> {
  if (targetUserId === actor.id) throw new HttpError(400, 'IMPERSONATION_SELF');

  // Nesting would make the audit trail ambiguous about who is really driving.
  if (actorSession.impersonatedBy) throw new HttpError(409, 'ALREADY_IMPERSONATING');

  const target = await db.query.users.findFirst({ where: eq(users.id, targetUserId) });
  if (!target) throw new HttpError(404, 'USER_NOT_FOUND');

  // No internal-on-internal: it would let one staff account launder its actions
  // through another, and it keeps every audit row exactly one hop deep.
  if (target.isInternal) throw new HttpError(403, 'IMPERSONATION_TARGET_INTERNAL');

  const { ipAddress, userAgent } = requestOrigin(c);

  await db.transaction(async (tx) => {
    await tx.delete(sessions).where(eq(sessions.id, actorSession.id));
    const session = await createSession(c, target.id, {
      impersonatedBy: actor.id,
      ttlSeconds: IMPERSONATION_TTL_SECONDS,
      tx,
    });
    await tx.insert(impersonationEvents).values({
      actorUserId: actor.id,
      targetUserId: target.id,
      sessionId: session.id,
      reason: reason ?? null,
      ipAddress,
      userAgent,
    });
  });

  return publicUser(target);
}

/**
 * End the current impersonation session and sign the actor back in as themselves,
 * on a fresh full-length session. Authorized purely by `session.impersonatedBy`: the
 * caller is currently the *target* user, so an internal check would be wrong here.
 */
export async function stopImpersonation(
  c: Context,
  session: Session,
): Promise<PublicUser> {
  const actorId = session.impersonatedBy;
  if (!actorId) throw new HttpError(400, 'NOT_IMPERSONATING');

  const actor = await db.query.users.findFirst({ where: eq(users.id, actorId) });
  // The actor's account disappeared mid-session (deleted while impersonating). There
  // is nobody to return to, so end the session rather than stranding the cookie.
  if (!actor) {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    throw new HttpError(401, 'SESSION_EXPIRED');
  }

  await db.transaction(async (tx) => {
    await tx
      .update(impersonationEvents)
      .set({ endedAt: new Date() })
      .where(
        and(
          eq(impersonationEvents.sessionId, session.id),
          isNull(impersonationEvents.endedAt),
        ),
      );
    await tx.delete(sessions).where(eq(sessions.id, session.id));
    await createSession(c, actor.id, { tx });
  });

  return publicUser(actor);
}
