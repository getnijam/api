import type { Context } from 'hono';
import { db } from '../db/client.js';
import { sessions } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { setSessionCookie, SESSION_TTL_MS } from '../lib/cookies.js';

/**
 * Create a session row for a user and set the session cookie. The raw token lives
 * only in the cookie; we persist its sha256 hash. Shared by password login and the
 * OAuth callbacks so they mint sessions identically.
 */
export async function createSession(c: Context, userId: string): Promise<void> {
  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(sessions).values({ userId, tokenHash, expiresAt });
  setSessionCookie(c, rawToken);
}
