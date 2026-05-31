import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { passwordResetTokens } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { sendPasswordResetEmail } from './email.js';

const TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour, single-use

/**
 * Invalidate any prior unused reset tokens, issue a fresh one, and email the raw
 * token. Only one active reset token per user at a time.
 */
export async function issuePasswordResetToken(userId: string, email: string): Promise<void> {
  await db
    .update(passwordResetTokens)
    .set({ usedAt: new Date() })
    .where(and(eq(passwordResetTokens.userId, userId), isNull(passwordResetTokens.usedAt)));

  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);

  await db.insert(passwordResetTokens).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
  });

  await sendPasswordResetEmail(email, rawToken);
}
