import { db } from '../db/client.js';
import { emailVerificationTokens } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { sendVerificationEmail } from './email.js';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24h, single-use

/** Issue a fresh verification token, persist its hash, and email the raw token. */
export async function issueVerificationToken(userId: string, email: string): Promise<void> {
  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);

  await db.insert(emailVerificationTokens).values({
    userId,
    tokenHash,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
  });

  await sendVerificationEmail(email, rawToken);
}
