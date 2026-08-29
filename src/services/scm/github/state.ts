import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../../lib/errors.js';

/**
 * HMAC-signed, time-boxed `state` for the GitHub App install redirect, CSRF
 * protection for the unauthenticated setup callback, exactly like Slack's. The
 * HMAC key is derived from the app private key (always present when configured),
 * so no extra secret env is needed.
 */
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete the install

export interface GitHubInstallState {
  orgId: string;
  userId: string;
}

function stateKey(): Buffer {
  const raw = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!raw) throw new HttpError(503, 'GITHUB_NOT_CONFIGURED');
  return createHash('sha256').update(`${raw}:github-install-state`).digest();
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

/** Mint a signed `state` binding the install to (org, user). */
export function signState(state: GitHubInstallState): string {
  const payload = Buffer.from(
    JSON.stringify({ o: state.orgId, u: state.userId, e: Date.now() + STATE_TTL_MS }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Verify + decode a `state` returned by GitHub. Throws `GITHUB_STATE_INVALID`. */
export function verifyState(raw: string): GitHubInstallState {
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) throw new HttpError(400, 'GITHUB_STATE_INVALID');

  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new HttpError(400, 'GITHUB_STATE_INVALID');
  }

  let decoded: { o?: string; u?: string; e?: number };
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(400, 'GITHUB_STATE_INVALID');
  }
  if (!decoded.o || !decoded.u || !decoded.e || decoded.e < Date.now()) {
    throw new HttpError(400, 'GITHUB_STATE_INVALID');
  }
  return { orgId: decoded.o, userId: decoded.u };
}
