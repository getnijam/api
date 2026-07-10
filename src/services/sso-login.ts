import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { ssoIdentities, users } from '../db/schema/index.js';
import type { Org, OrgSsoConnection, User } from '../db/schema/index.js';
import type { OidcIdentity } from './oidc/types.js';
import { emailDomain, verifiedDomainsFor } from './sso-config.js';

/** A reason an SSO login couldn't complete (the callback maps it to a redirect). */
export class SsoLoginError extends Error {
  constructor(
    public readonly reason:
      | 'sso_unavailable' // org not Pro / connection disabled
      | 'no_email' // the IdP returned no usable email
      | 'domain_not_allowed', // email domain isn't a verified domain of the org
  ) {
    super(reason);
    this.name = 'SsoLoginError';
  }
}

/**
 * Resolve an OIDC identity to a Nijam user for an org SSO connection. SSO is an
 * **authentication** method only: it verifies who the person is (find, link, or create
 * their Nijam account) but does **not** grant org membership. Membership comes from an
 * invitation or verified-domain auto-join (the user joins from their org picker). Keeping
 * authentication and authorization separate means a user removed from an enforcing org is
 * never locked out of Nijam as a whole.
 *
 * Trust model: the email is trusted because the org **DNS-verified its domain**, not
 * because the IdP set `email_verified` (Azure AD omits it), so we require the returned
 * email's domain to be a verified domain of the org.
 */
export async function resolveSsoLogin(
  conn: OrgSsoConnection,
  org: Org,
  identity: OidcIdentity,
): Promise<User> {
  // Re-check the Pro gate on every login (a Pro org that downgraded loses SSO immediately)
  // plus the connection's own kill switch.
  if (org.plan !== 'pro' || conn.status !== 'active') {
    throw new SsoLoginError('sso_unavailable');
  }
  if (!identity.email) throw new SsoLoginError('no_email');

  const verified = await verifiedDomainsFor(org.id);
  if (!verified.has(emailDomain(identity.email))) {
    throw new SsoLoginError('domain_not_allowed');
  }

  return resolveUser(conn, identity);
}

/** Find, link, or create the user behind this identity. No org-membership side effects. */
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

  // 3. New user. Email is trusted (verified domain), so mark it verified; password is null
  // (SSO-only until they set one via reset). They authenticate now, and can join the org
  // from their picker if its domain has auto-join on.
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
