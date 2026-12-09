import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { oauthAccounts, users } from '../db/schema/index.js';
import type { User } from '../db/schema/index.js';
import type { OAuthIdentity } from './oauth/types.js';
import { isSsoEnforced } from '../lib/sso.js';
import { isSignupOpen } from '../lib/limits.js';
import { hasPendingInvitation } from './org-invite.js';

/** A reason the OAuth login couldn't complete (the callback maps it to a redirect). */
export class OAuthLoginError extends Error {
  constructor(public readonly reason: 'unverified_email' | 'sso_enforced' | 'signup_disabled') {
    super(reason);
    this.name = 'OAuthLoginError';
  }
}

/** A reason linking a provider to a signed-in user failed. */
export class OAuthLinkError extends Error {
  constructor(public readonly reason: 'unverified_email' | 'in_use' | 'email_mismatch') {
    super(reason);
    this.name = 'OAuthLinkError';
  }
}

/**
 * Attach a provider identity to an **existing, signed-in** user (the "connect from
 * settings" flow). The provider's email must be **verified** AND **match the
 * account's email**, so every sign-in method for an account resolves to the same
 * identity. Also refuses an identity already linked to a *different* user.
 */
export async function linkProviderToUser(userId: string, identity: OAuthIdentity): Promise<void> {
  if (!identity.email || !identity.emailVerified) throw new OAuthLinkError('unverified_email');

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new Error('link target user not found'); // edge: deleted mid-flow

  // Strict policy: a linked provider must use the same email as the account.
  if (identity.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new OAuthLinkError('email_mismatch');
  }

  const existing = await db.query.oauthAccounts.findFirst({
    where: and(
      eq(oauthAccounts.provider, identity.provider),
      eq(oauthAccounts.providerUserId, identity.providerUserId),
    ),
  });
  if (existing) {
    if (existing.userId !== userId) throw new OAuthLinkError('in_use');
    return; // already linked to this user, no-op
  }

  await db.insert(oauthAccounts).values({
    userId,
    provider: identity.provider,
    providerUserId: identity.providerUserId,
    email: identity.email,
  });
}

/**
 * Resolve an OAuth identity to a Nijam user, **email is the identity key**:
 *
 * 1. Already-linked provider account → that user (works even if the provider later
 *    hides the email, e.g. GitHub private email).
 * 2. Else a user with the same email exists → link this provider to it (account merge).
 * 3. Else create a new user, unless sign-up is turned off and the email holds no
 *    invitation (`SIGNUP_DISABLED`): then "Continue with Google" must not be a sign-up
 *    form under another name.
 *
 * Linking (2) or creating (3) requires a provider-**verified** email, this is what
 * stops someone from claiming an existing account via an unverified social email.
 */
export async function resolveOAuthLogin(identity: OAuthIdentity): Promise<User> {
  // With `SSO_ENFORCED` social sign-in is off for everyone.
  if (isSsoEnforced()) throw new OAuthLoginError('sso_enforced');

  // 1. Existing link.
  const link = await db.query.oauthAccounts.findFirst({
    where: and(
      eq(oauthAccounts.provider, identity.provider),
      eq(oauthAccounts.providerUserId, identity.providerUserId),
    ),
  });
  if (link) {
    const user = await db.query.users.findFirst({ where: eq(users.id, link.userId) });
    if (user) return user;
  }

  // Linking to / creating an account is only safe with a provider-verified email.
  if (!identity.email || !identity.emailVerified) {
    throw new OAuthLoginError('unverified_email');
  }

  // 2. Merge into an existing account with this email.
  const existing = await db.query.users.findFirst({ where: eq(users.email, identity.email) });
  if (existing) {
    await linkAccount(existing.id, identity);
    // Backfill a display name if the account doesn't have one yet.
    if (!existing.name && identity.name) {
      await db
        .update(users)
        .set({ name: identity.name, updatedAt: new Date() })
        .where(eq(users.id, existing.id));
    }
    return existing;
  }

  // 3. New user. With sign-up turned off only an invited email gets an account here.
  if (!(await isSignupOpen()) && !(await hasPendingInvitation(identity.email))) {
    throw new OAuthLoginError('signup_disabled');
  }
  // The provider already verified the email, so mark it verified.
  const [created] = await db
    .insert(users)
    .values({
      email: identity.email,
      name: identity.name,
      emailVerifiedAt: new Date(),
      passwordHash: null,
    })
    .returning();
  await linkAccount(created!.id, identity);
  return created!;
}

async function linkAccount(userId: string, identity: OAuthIdentity): Promise<void> {
  await db
    .insert(oauthAccounts)
    .values({
      userId,
      provider: identity.provider,
      providerUserId: identity.providerUserId,
      email: identity.email,
    })
    .onConflictDoNothing({ target: [oauthAccounts.provider, oauthAccounts.providerUserId] });
}
