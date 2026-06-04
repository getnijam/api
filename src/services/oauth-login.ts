import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { oauthAccounts, users } from '../db/schema/index.js';
import type { User } from '../db/schema/index.js';
import type { OAuthIdentity } from './oauth/types.js';

/** A reason the OAuth login couldn't complete (the callback maps it to a redirect). */
export class OAuthLoginError extends Error {
  constructor(public readonly reason: 'unverified_email') {
    super(reason);
    this.name = 'OAuthLoginError';
  }
}

/**
 * Resolve an OAuth identity to a Nijam user — **email is the identity key**:
 *
 * 1. Already-linked provider account → that user (works even if the provider later
 *    hides the email, e.g. GitHub private email).
 * 2. Else a user with the same email exists → link this provider to it (account merge).
 * 3. Else create a new user.
 *
 * Linking (2) or creating (3) requires a provider-**verified** email — this is what
 * stops someone from claiming an existing account via an unverified social email.
 */
export async function resolveOAuthLogin(identity: OAuthIdentity): Promise<User> {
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

  // 3. New user — the provider already verified the email, so mark it verified.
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
