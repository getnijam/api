import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ssoIdentities, users, orgMembers } from '../db/schema/index.js';
import type { Org, OrgSsoConnection, User } from '../db/schema/index.js';
import type { OidcIdentity } from './oidc/types.js';
import { emailDomain, verifiedDomainsFor } from './sso-config.js';
import { getMembership } from './org.js';

/** A reason an SSO login couldn't complete (the callback maps it to a redirect). */
export class SsoLoginError extends Error {
  constructor(
    public readonly reason:
      | 'sso_unavailable' // org not Pro / connection disabled
      | 'no_email' // the IdP returned no usable email
      | 'domain_not_allowed' // email domain isn't a verified domain of this connection
      | 'not_provisioned', // JIT off and the user isn't an existing member
  ) {
    super(reason);
    this.name = 'SsoLoginError';
  }
}

/**
 * Resolve an OIDC identity to a Nijam user for an org SSO connection, **provisioning
 * org membership** along the way (the whole point of enterprise SSO — the IdP governs
 * who's in the org). Differs from social login's resolveOAuthLogin, which never touches
 * org membership.
 *
 * Trust model: the email is trusted because the org **DNS-verified its domain**, not
 * because the IdP set `email_verified` (Azure AD omits it). So we require the returned
 * email's domain to be a verified domain of this connection.
 *
 * 1. Existing `sso_identities` link → that user.
 * 2. Else a user with this email exists → link this connection to it.
 * 3. Else JIT on → create the user; JIT off → reject `not_provisioned`.
 * Then ensure org membership (JIT on adds it; JIT off requires it to already exist).
 */
export async function resolveSsoLogin(
  conn: OrgSsoConnection,
  org: Org,
  identity: OidcIdentity,
): Promise<User> {
  // Re-check the Pro gate on every login (defense in depth — a Pro org that downgraded
  // after configuring SSO loses it immediately) plus the connection's own kill switch.
  if (org.plan !== 'pro' || conn.status !== 'active') {
    throw new SsoLoginError('sso_unavailable');
  }
  if (!identity.email) throw new SsoLoginError('no_email');

  const verified = await verifiedDomainsFor(conn.id);
  if (!verified.has(emailDomain(identity.email))) {
    throw new SsoLoginError('domain_not_allowed');
  }

  const user = await resolveUser(conn, identity);
  await ensureMembership(conn, org, user.id);
  return user;
}

/** Find/link/create the user behind this identity (no membership side effects). */
async function resolveUser(conn: OrgSsoConnection, identity: OidcIdentity): Promise<User> {
  // 1. Existing link for this connection.
  const link = await db.query.ssoIdentities.findFirst({
    where: and(eq(ssoIdentities.connectionId, conn.id), eq(ssoIdentities.sub, identity.sub)),
  });
  if (link) {
    const linked = await db.query.users.findFirst({ where: eq(users.id, link.userId) });
    if (linked) return linked;
  }

  // 2. Merge into an existing account with this (domain-verified) email.
  const existing = await db.query.users.findFirst({
    where: eq(users.email, identity.email),
  });
  if (existing) {
    await linkIdentity(conn.id, existing.id, identity);
    if (!existing.name && identity.name) {
      await db
        .update(users)
        .set({ name: identity.name, updatedAt: new Date() })
        .where(eq(users.id, existing.id));
    }
    return existing;
  }

  // 3. New user — only with JIT on. Email is trusted (verified domain), so mark verified.
  if (!conn.jitProvisioning) throw new SsoLoginError('not_provisioned');
  const [created] = await db
    .insert(users)
    .values({
      email: identity.email,
      name: identity.name,
      emailVerifiedAt: new Date(),
      passwordHash: null,
    })
    .returning();
  await linkIdentity(conn.id, created!.id, identity);
  return created!;
}

/** Ensure the user is a member of the org — JIT adds them; otherwise they must already be one. */
async function ensureMembership(conn: OrgSsoConnection, org: Org, userId: string): Promise<void> {
  const membership = await getMembership(userId, org.id);
  if (membership) return;
  if (!conn.jitProvisioning) throw new SsoLoginError('not_provisioned');
  await db
    .insert(orgMembers)
    .values({ orgId: org.id, userId, role: conn.defaultRole })
    .onConflictDoNothing({ target: [orgMembers.orgId, orgMembers.userId] });
}

async function linkIdentity(
  connectionId: string,
  userId: string,
  identity: OidcIdentity,
): Promise<void> {
  await db
    .insert(ssoIdentities)
    .values({ connectionId, userId, sub: identity.sub, email: identity.email })
    .onConflictDoNothing({ target: [ssoIdentities.connectionId, ssoIdentities.sub] });
}
