import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { twoFactorChallenges, userTotpBackupCodes, userTotpSecrets } from '../db/schema/index.js';
import { decryptSecret, generateToken, hashToken } from '../lib/crypto.js';
import { hashBackupCode, verifyTotp } from './totp.js';

// How long a "password OK, awaiting 2FA code" challenge stays valid.
const CHALLENGE_TTL_MS = 10 * 60 * 1000;

/** Mint a login 2FA challenge for a user and return the raw token (sent to the client). */
export async function createTwoFactorChallenge(userId: string): Promise<string> {
  const raw = generateToken();
  await db.insert(twoFactorChallenges).values({
    userId,
    tokenHash: hashToken(raw),
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
  });
  return raw;
}

/**
 * Resolve a challenge token to its `{ id, userId }`, or null when unknown/expired.
 * Expired rows are deleted here; a valid row is left in place so a mistyped code doesn't
 * force the user to sign in again — the caller deletes it via {@link deleteTwoFactorChallenge}
 * only once the code verifies (the short TTL + auth rate-limiting bound brute force).
 */
export async function resolveTwoFactorChallenge(
  rawToken: string,
): Promise<{ id: string; userId: string } | null> {
  const challenge = await db.query.twoFactorChallenges.findFirst({
    where: eq(twoFactorChallenges.tokenHash, hashToken(rawToken)),
  });
  if (!challenge) return null;
  if (challenge.expiresAt < new Date()) {
    await db.delete(twoFactorChallenges).where(eq(twoFactorChallenges.id, challenge.id));
    return null;
  }
  return { id: challenge.id, userId: challenge.userId };
}

/** Delete a consumed challenge (called once the second factor verifies). */
export async function deleteTwoFactorChallenge(id: string): Promise<void> {
  await db.delete(twoFactorChallenges).where(eq(twoFactorChallenges.id, id));
}

/**
 * Verify a second factor for a user whose 2FA is enabled: either a current TOTP code
 * from their confirmed secret, or an unused backup code (consumed on success). Returns
 * true on success. Shared by the login-2fa step and sensitive re-auth (disable).
 */
export async function verifyActiveSecondFactor(userId: string, code: string): Promise<boolean> {
  const secretRow = await db.query.userTotpSecrets.findFirst({
    where: eq(userTotpSecrets.userId, userId),
  });
  if (secretRow?.confirmedAt && verifyTotp(decryptSecret(secretRow.secret), code)) {
    return true;
  }

  // Fall back to a one-time backup code: match an unused hash and consume it.
  const backup = await db.query.userTotpBackupCodes.findFirst({
    where: and(
      eq(userTotpBackupCodes.userId, userId),
      eq(userTotpBackupCodes.codeHash, hashBackupCode(code)),
      isNull(userTotpBackupCodes.usedAt),
    ),
  });
  if (!backup) return false;
  await db
    .update(userTotpBackupCodes)
    .set({ usedAt: new Date() })
    .where(eq(userTotpBackupCodes.id, backup.id));
  return true;
}
