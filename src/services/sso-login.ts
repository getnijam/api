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
      | 'not_provisioned', // JIT off and the user has no Nijam account yet (invite them first)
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
 * Then add org membership when JIT is on. When JIT is off we leave membership unchanged —
 * the user still authenticates (and can reach other orgs they belong to); they just
 * aren't auto-added to this one. Authentication and org membership are kept separate so a
 * user removed from an enforcing org is never locked out of Nijam as a whole.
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

/**
 * Add the user to the org when JIT is on. When JIT is off we do NOT auto-add them — but
 * we also must NOT block the login: SSO has authenticated the identity (the IdP vouched
 * for the email), and membership in *this* org is separate authorization. Throwing here
 * would lock a user out of Nijam entirely — including other orgs they belong to — just
 * because the enforcing org removed them. (To truly revoke SSO access, the org
 * deprovisions the user in the IdP, which stops them authenticating at all.)
 */
async function ensureMembership(conn: OrgSsoConnection, org: Org, userId: string): Promise<void> {
  const membership = await getMembership(userId, org.id);
  if (membership || !conn.jitProvisioning) return;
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
