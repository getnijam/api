import type { Context } from 'hono';
import { db } from '../db/client.js';
import type { Db } from '../db/client.js';
import { sessions } from '../db/schema/index.js';
import type { Session } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';
import { setSessionCookie, SESSION_TTL_SECONDS } from '../lib/cookies.js';

/** The `tx` handle Drizzle hands to a `db.transaction` callback. */
export type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

type CreateSessionOptions = {
  /**
   * Set only when minting an impersonation session: the internal user driving it.
   * Stored on the row so "stop impersonating" knows who to return to, and so the
   * write guard can recognize the session.
   */
  impersonatedBy?: string;
  /** Overrides the 30-day default (impersonation uses a 15-minute session). */
  ttlSeconds?: number;
  /** Runs the insert inside an existing transaction instead of on the pool. */
  tx?: DbTx;
};

/**
 * Create a session row for a user and set the session cookie. The raw token lives
 * only in the cookie; we persist its sha256 hash. Shared by password login and the
 * OAuth callbacks so they mint sessions identically.
 */
export async function createSession(
  c: Context,
  userId: string,
  options: CreateSessionOptions = {},
): Promise<Session> {
  const { impersonatedBy, ttlSeconds = SESSION_TTL_SECONDS, tx } = options;
  const rawToken = generateToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
  const [session] = await (tx ?? db)
    .insert(sessions)
    .values({ userId, tokenHash, expiresAt, impersonatedBy })
    .returning();
  setSessionCookie(c, rawToken, ttlSeconds);
  return session!;
}
