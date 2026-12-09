import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs, orgMembers, orgInvitations, users } from '../db/schema/index.js';
import type { OrgInvitation, User } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { sendOrgInviteEmail } from './email.js';
import { getMembership, countAdmins, type OrgRole } from './org.js';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface MemberRow {
  userId: string;
  email: string;
  name: string | null;
  role: OrgRole;
  avatarObjectKey: string | null;
  avatarUpdatedAt: Date | null;
  joinedAt: Date;
}

/** Members of an org (joined to their user), oldest first. */
export async function listMembers(orgId: string): Promise<MemberRow[]> {
  return db
    .select({
      userId: orgMembers.userId,
      email: users.email,
      name: users.name,
      role: orgMembers.role,
      avatarObjectKey: users.avatarObjectKey,
      avatarUpdatedAt: users.avatarUpdatedAt,
      joinedAt: orgMembers.createdAt,
    })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(eq(orgMembers.orgId, orgId))
    .orderBy(orgMembers.createdAt);
}

/**
 * Remove a member. Self-removal is blocked (that's "leaving", which is out of
 * scope), which also keeps every org with at least one member.
 */
export async function removeMember(
  orgId: string,
  userId: string,
  requesterId: string,
): Promise<void> {
  if (userId === requesterId) throw new HttpError(400, 'CANNOT_REMOVE_SELF');
  const target = await getMembership(userId, orgId);
  if (!target) throw new HttpError(404, 'MEMBER_NOT_FOUND');
  // Never strip an org of its last admin.
  if (target.role === 'admin' && (await countAdmins(orgId)) <= 1) {
    throw new HttpError(400, 'LAST_ADMIN');
  }
  await db
    .delete(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
}

/**
 * Change a member's role. Blocks demoting the last admin so every org keeps one.
 * No-op if the role is unchanged.
 */
export async function changeMemberRole(
  orgId: string,
  targetUserId: string,
  role: OrgRole,
): Promise<void> {
  const target = await getMembership(targetUserId, orgId);
  if (!target) throw new HttpError(404, 'MEMBER_NOT_FOUND');
  if (target.role === role) return;
  if (
    target.role === 'admin' &&
    role === 'member' &&
    (await countAdmins(orgId)) <= 1
  ) {
    throw new HttpError(400, 'LAST_ADMIN');
  }
  await db
    .update(orgMembers)
    .set({ role })
    .where(
      and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, targetUserId)),
    );
}

/** Pending (not-yet-accepted) invitations for an org, newest first. */
export async function listInvites(orgId: string): Promise<OrgInvitation[]> {
  return db
    .select()
    .from(orgInvitations)
    .where(
      and(eq(orgInvitations.orgId, orgId), isNull(orgInvitations.acceptedAt)),
    )
    .orderBy(desc(orgInvitations.createdAt));
}

/**
 * Invite an email to an org. Reissues (new token + expiry) any existing pending
 * invite for the same address rather than creating a duplicate. Emails the link.
 */
export async function inviteToOrg(
  orgId: string,
  rawEmail: string,
  invitedByUserId: string,
  role: OrgRole = 'member',
): Promise<OrgInvitation> {
  const email = rawEmail.trim().toLowerCase();

  // Already a member (case-insensitive email match)?
  const memberWithEmail = await db
    .select({ id: orgMembers.id })
    .from(orgMembers)
    .innerJoin(users, eq(users.id, orgMembers.userId))
    .where(
      and(eq(orgMembers.orgId, orgId), sql`lower(${users.email}) = ${email}`),
    )
    .limit(1);
  if (memberWithEmail.length > 0) throw new HttpError(409, 'ALREADY_MEMBER');

  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + INVITE_TTL_MS);

  const pending = await db
    .select()
    .from(orgInvitations)
    .where(
      and(
        eq(orgInvitations.orgId, orgId),
        eq(orgInvitations.email, email),
        isNull(orgInvitations.acceptedAt),
      ),
    )
    .limit(1);

  let invite: OrgInvitation;
  if (pending[0]) {
    const [updated] = await db
      .update(orgInvitations)
      // Reissuing also un-rejects: re-inviting a declined invitee reactivates the
      // invite (new token + expiry, rejectedAt cleared) and re-sends the email.
      .set({
        tokenHash,
        expiresAt,
        invitedByUserId,
        role,
        rejectedAt: null,
        createdAt: new Date(),
      })
      .where(eq(orgInvitations.id, pending[0].id))
      .returning();
    invite = updated!;
  } else {
    const [inserted] = await db
      .insert(orgInvitations)
      .values({ orgId, email, tokenHash, invitedByUserId, role, expiresAt })
      .returning();
    invite = inserted!;
  }

  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  const inviter = await db.query.users.findFirst({
    where: eq(users.id, invitedByUserId),
  });
  await sendOrgInviteEmail(
    email,
    rawToken,
    org?.name ?? 'your team',
    inviter?.name ?? null,
  );

  return invite;
}

/** Revoke (delete) a pending invitation belonging to an org. */
export async function revokeInvite(
  orgId: string,
  inviteId: string,
): Promise<void> {
  const deleted = await db
    .delete(orgInvitations)
    .where(
      and(eq(orgInvitations.orgId, orgId), eq(orgInvitations.id, inviteId)),
    )
    .returning({ id: orgInvitations.id });
  if (deleted.length === 0) throw new HttpError(404, 'INVITE_NOT_FOUND');
}

export type InviteStatus = 'pending' | 'expired' | 'accepted' | 'rejected';

export interface InvitePreview {
  orgId: string;
  orgName: string;
  email: string;
  status: InviteStatus;
}

function inviteStatus(inv: OrgInvitation): InviteStatus {
  if (inv.acceptedAt) return 'accepted';
  if (inv.rejectedAt) return 'rejected';
  if (inv.expiresAt < new Date()) return 'expired';
  return 'pending';
}

/** Resolve a raw token to its org name + target email + status (no auth). */
export async function previewInvite(rawToken: string): Promise<InvitePreview> {
  const tokenHash = hashToken(rawToken);
  const inv = await db.query.orgInvitations.findFirst({
    where: eq(orgInvitations.tokenHash, tokenHash),
    with: { org: true },
  });
  if (!inv) throw new HttpError(404, 'INVITE_NOT_FOUND');
  return {
    orgId: inv.orgId,
    orgName: inv.org.name,
    email: inv.email,
    status: inviteStatus(inv),
  };
}

/**
 * Accept an invitation as the authenticated user. Validates expiry + that the
 * signed-in email matches the invite, then adds the membership (idempotently).
 */
export async function acceptInvite(
  rawToken: string,
  user: User,
): Promise<{ orgId: string; orgName: string }> {
  const inv = await db.query.orgInvitations.findFirst({
    where: eq(orgInvitations.tokenHash, hashToken(rawToken)),
    with: { org: true },
  });
  if (!inv) throw new HttpError(404, 'INVITE_NOT_FOUND');
  return finalizeAccept(inv, user);
}

/**
 * Accept an invitation by its id, for in-app acceptance (the user found the invite on
 * their /orgs or profile page, not via the emailed token). Same email-match and expiry
 * checks as the token flow.
 */
export async function acceptInviteById(
  invitationId: string,
  user: User,
): Promise<{ orgId: string; orgName: string }> {
  const inv = await db.query.orgInvitations.findFirst({
    where: eq(orgInvitations.id, invitationId),
    with: { org: true },
  });
  if (!inv) throw new HttpError(404, 'INVITE_NOT_FOUND');
  return finalizeAccept(inv, user);
}

/**
 * Decline an invitation by its id. Marks `rejectedAt` (the row is kept, not deleted)
 * so the inviting admin sees it was declined and can re-invite. Validates the invite
 * is addressed to this user; a no-op if already accepted.
 */
export async function rejectInviteById(
  invitationId: string,
  user: User,
): Promise<void> {
  const inv = await db.query.orgInvitations.findFirst({
    where: eq(orgInvitations.id, invitationId),
  });
  if (!inv) throw new HttpError(404, 'INVITE_NOT_FOUND');
  if (user.email.toLowerCase() !== inv.email.toLowerCase()) {
    throw new HttpError(403, 'INVITE_EMAIL_MISMATCH');
  }
  if (inv.acceptedAt) return; // already joined, nothing to decline
  if (inv.rejectedAt) return; // already declined, idempotent
  await db
    .update(orgInvitations)
    .set({ rejectedAt: new Date() })
    .where(eq(orgInvitations.id, inv.id));
}

/** Shared accept logic for both the token and the id flows. `inv` includes its `org`. */
async function finalizeAccept(
  inv: OrgInvitation & { org: { id: string; name: string } },
  user: User,
): Promise<{ orgId: string; orgName: string }> {
  if (!inv.acceptedAt && inv.expiresAt < new Date())
    throw new HttpError(400, 'INVITE_EXPIRED');
  if (user.email.toLowerCase() !== inv.email.toLowerCase()) {
    throw new HttpError(403, 'INVITE_EMAIL_MISMATCH');
  }

  await db.transaction(async (tx) => {
    // Idempotent: re-accepting (already a member) is a no-op via the unique(orgId,userId)
    // constraint, an existing member keeps their current role.
    await tx
      .insert(orgMembers)
      .values({ orgId: inv.orgId, userId: user.id, role: inv.role })
      .onConflictDoNothing();
    if (!inv.acceptedAt) {
      await tx
        .update(orgInvitations)
        // Clear any prior rejection, accepting supersedes a decline.
        .set({ acceptedAt: new Date(), rejectedAt: null })
        .where(eq(orgInvitations.id, inv.id));
    }
  });

  return { orgId: inv.orgId, orgName: inv.org.name };
}

/** The shared "still open" test for an invitation: not accepted, not declined, not expired. */
function pendingInvitationWhere(email: string) {
  return and(
    sql`lower(${orgInvitations.email}) = ${email.toLowerCase()}`,
    isNull(orgInvitations.acceptedAt),
    isNull(orgInvitations.rejectedAt),
    gt(orgInvitations.expiresAt, new Date()),
  );
}

/**
 * Whether `email` holds a live invitation. With `rawToken` the invitation must be the
 * one that token belongs to (the sign-up form, where the email is not yet proven);
 * without it any live invitation counts (Google or GitHub sign-in, where the provider
 * has verified the email). Used only to let invited people through `SIGNUP_DISABLED`.
 */
export async function hasPendingInvitation(email: string, rawToken?: string): Promise<boolean> {
  const where = rawToken
    ? and(pendingInvitationWhere(email), eq(orgInvitations.tokenHash, hashToken(rawToken)))
    : pendingInvitationWhere(email);
  const row = await db.query.orgInvitations.findFirst({ where, columns: { id: true } });
  return Boolean(row);
}

export type PendingInvitation = {
  id: string;
  orgId: string;
  orgName: string;
  role: OrgRole;
  invitedByName: string | null;
  expiresAt: string;
};

/** Pending (unaccepted, unexpired) invitations addressed to this email, newest first. */
export async function listUserPendingInvitations(
  email: string,
): Promise<PendingInvitation[]> {
  const rows = await db
    .select({
      id: orgInvitations.id,
      orgId: orgInvitations.orgId,
      orgName: orgs.name,
      role: orgInvitations.role,
      invitedByName: users.name,
      expiresAt: orgInvitations.expiresAt,
    })
    .from(orgInvitations)
    .innerJoin(orgs, eq(orgs.id, orgInvitations.orgId))
    .leftJoin(users, eq(users.id, orgInvitations.invitedByUserId))
    .where(
      and(
        sql`lower(${orgInvitations.email}) = ${email.toLowerCase()}`,
        isNull(orgInvitations.acceptedAt),
        isNull(orgInvitations.rejectedAt),
        gt(orgInvitations.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(orgInvitations.createdAt));

  return rows.map((r) => ({
    id: r.id,
    orgId: r.orgId,
    orgName: r.orgName,
    role: r.role,
    invitedByName: r.invitedByName,
    expiresAt: r.expiresAt.toISOString(),
  }));
}
