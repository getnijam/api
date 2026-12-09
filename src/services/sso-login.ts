import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs, orgMembers, ssoIdentities, users } from '../db/schema/index.js';
import type { SsoIdentity, User } from '../db/schema/index.js';
import type { SsoConfig } from '../lib/sso.js';
import { log } from '../lib/logger.js';
import type { OidcIdentity } from './oidc/types.js';

/** A reason a single sign-on couldn't complete (the callback maps it to a redirect). */
export class SsoLoginError extends Error {
  constructor(public readonly reason: 'no_email') {
    super(reason);
    this.name = 'SsoLoginError';
  }
}

/**
 * Resolve an OIDC identity to a Nijam user: find, link, or create the account, then
 * apply auto-join.
 *
 * Trust model: the operator chose the provider, so whatever email it reports is
 * accepted. There is no allow-list. An identity whose email matches an existing account
 * signs in as that account, which is why the issuer must be one that only the
 * operator's own people can sign in to (a company Okta or Entra tenant, not a shared
 * issuer anyone can register with).
 *
 * This path stays open when `SIGNUP_DISABLED` is set: a first sign-in through the
 * provider still creates the account.
 */
export async function resolveSsoLogin(sso: SsoConfig, identity: OidcIdentity): Promise<User> {
  if (!identity.email) throw new SsoLoginError('no_email');
  const { user, link } = await resolveUser(sso.issuerUrl, identity);
  if (sso.autoJoinOrgId) await autoJoin(sso.autoJoinOrgId, user, link);
  return user;
}

/** Find, link, or create the user behind this identity. */
async function resolveUser(
  issuer: string,
  identity: OidcIdentity,
): Promise<{ user: User; link: SsoIdentity }> {
  // 1. Existing link for this provider.
  const existingLink = await db.query.ssoIdentities.findFirst({
    where: and(eq(ssoIdentities.issuer, issuer), eq(ssoIdentities.sub, identity.sub)),
  });
  if (existingLink) {
    const linked = await db.query.users.findFirst({ where: eq(users.id, existingLink.userId) });
    if (linked) return { user: linked, link: existingLink };
  }

  // 2. Merge into an existing account with this email.
  const existing = await db.query.users.findFirst({
    where: eq(users.email, identity.email),
  });
  if (existing) {
    const link = await linkIdentity(issuer, existing.id, identity);
    if (!existing.name && identity.name) {
      await db
        .update(users)
        .set({ name: identity.name, updatedAt: new Date() })
        .where(eq(users.id, existing.id));
    }
    return { user: existing, link };
  }

  // 3. New user. The provider vouches for the email, so mark it verified; password is
  // null (single sign-on only until they set one via reset).
  const [created] = await db
    .insert(users)
    .values({
      email: identity.email,
      name: identity.name,
      emailVerifiedAt: new Date(),
      passwordHash: null,
    })
    .returning();
  const link = await linkIdentity(issuer, created!.id, identity);
  return { user: created!, link };
}

async function linkIdentity(
  issuer: string,
  userId: string,
  identity: OidcIdentity,
): Promise<SsoIdentity> {
  const [inserted] = await db
    .insert(ssoIdentities)
    .values({ issuer, userId, sub: identity.sub, email: identity.email })
    .onConflictDoNothing({ target: [ssoIdentities.issuer, ssoIdentities.sub] })
    .returning();
  if (inserted) return inserted;
  // Lost a race with a parallel sign-in of the same identity: read the winner's row.
  const row = await db.query.ssoIdentities.findFirst({
    where: and(eq(ssoIdentities.issuer, issuer), eq(ssoIdentities.sub, identity.sub)),
  });
  return row!;
}

/**
 * Add the person to the auto-join org as a member, once (`SSO_AUTO_JOIN_ORG_ID`). The
 * identity row remembers the org it was last joined to, so an admin removing someone is
 * final, and people who signed in before the variable was set are added at their next
 * sign-in. A wrong or deleted org never blocks sign-in: it is logged and skipped.
 */
async function autoJoin(orgId: string, user: User, link: SsoIdentity): Promise<void> {
  if (link.autoJoinedOrgId === orgId) return;
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId), columns: { id: true } });
  if (!org) {
    log.error(
      { event: 'auth.sso.auto_join_org_missing', orgId },
      'SSO_AUTO_JOIN_ORG_ID names an organization that does not exist, nobody is being added',
    );
    return;
  }
  await db.transaction(async (tx) => {
    // An existing member (invited earlier, or the org's creator) keeps their role.
    await tx.insert(orgMembers).values({ orgId, userId: user.id, role: 'member' }).onConflictDoNothing();
    await tx
      .update(ssoIdentities)
      .set({ autoJoinedOrgId: orgId })
      .where(eq(ssoIdentities.id, link.id));
  });
  log.info({ event: 'auth.sso.auto_joined', orgId, userId: user.id }, 'added to the auto-join organization');
}
