import * as Sentry from '@sentry/node';
import { lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  emailVerificationTokens,
  passwordResetTokens,
  sessions,
  twoFactorChallenges,
} from '../db/schema/index.js';
import { log } from '../lib/logger.js';

// Expired sessions and one-time tokens are only ever checked, never deleted, so without
// this sweep they pile up forever on every instance. A row is kept for this long after
// it expires, so a link opened late still gets "this link has expired"
// (`VERIFICATION_TOKEN_EXPIRED`, `RESET_TOKEN_EXPIRED`, `SESSION_EXPIRED`) rather than
// "invalid".
const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type SweptTokens = {
  sessions: number;
  emailVerificationTokens: number;
  passwordResetTokens: number;
  twoFactorChallenges: number;
};

/**
 * Delete sessions and one-time tokens that expired more than `GRACE_MS` ago.
 * Idempotent, so every API process can run it on its own timer. The cutoff is a JS
 * `Date`, compared the same way the rows were written (`new Date(...)`), so the
 * no-time-zone `timestamp` columns line up.
 */
export async function sweepExpiredTokens(now: Date = new Date()): Promise<SweptTokens> {
  const cutoff = new Date(now.getTime() - GRACE_MS);
  const [s, v, r, t] = await Promise.all([
    db.delete(sessions).where(lt(sessions.expiresAt, cutoff)).returning({ id: sessions.id }),
    db
      .delete(emailVerificationTokens)
      .where(lt(emailVerificationTokens.expiresAt, cutoff))
      .returning({ id: emailVerificationTokens.id }),
    db
      .delete(passwordResetTokens)
      .where(lt(passwordResetTokens.expiresAt, cutoff))
      .returning({ id: passwordResetTokens.id }),
    db
      .delete(twoFactorChallenges)
      .where(lt(twoFactorChallenges.expiresAt, cutoff))
      .returning({ id: twoFactorChallenges.id }),
  ]);
  return {
    sessions: s.length,
    emailVerificationTokens: v.length,
    passwordResetTokens: r.length,
    twoFactorChallenges: t.length,
  };
}

function runSweep(): void {
  sweepExpiredTokens()
    .then((swept) => {
      const total = Object.values(swept).reduce((sum, n) => sum + n, 0);
      if (total === 0) return;
      log.info({ event: 'auth.tokens.swept', ...swept }, `deleted ${total} expired token row(s)`);
    })
    .catch((err: unknown) => {
      log.error({ event: 'auth.tokens.sweep_failed', err }, 'expired token sweep failed');
      Sentry.captureException(err);
    });
}

/**
 * Sweep once at boot, then every six hours. A plain `setInterval` (no queue, no
 * worker), `unref()`'d so it never keeps the process alive on shutdown.
 */
export function startTokenSweeper(intervalMs = SWEEP_INTERVAL_MS): void {
  runSweep();
  const timer = setInterval(runSweep, intervalMs);
  timer.unref();
}
