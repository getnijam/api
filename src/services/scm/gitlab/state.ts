import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../../../lib/errors.js';

/**
 * HMAC-signed, time-boxed `state` for the GitLab OAuth redirect, CSRF protection for
 * the unauthenticated callback, exactly like Slack's and GitHub's. The HMAC key is
 * derived from the OAuth client secret (always present when configured), so no extra
 * secret env is needed.
 *
 * The same key also derives the **PKCE verifier**. GitLab recommends PKCE, but a
 * stateless callback has nowhere to park a verifier between the two legs; deriving it
 * from the signed state means the callback can recompute it, and it stays unguessable
 * without the server key. See plans/GITLAB_PLAN.md section 4.
 */
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete the consent

export interface GitlabConnectState {
  orgId: string;
  userId: string;
}

function stateKey(): Buffer {
  const raw = process.env.GITLAB_CLIENT_SECRET;
  if (!raw) throw new HttpError(503, 'GITLAB_NOT_CONFIGURED');
  return createHash('sha256').update(`${raw}:gitlab-connect-state`).digest();
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

/** Mint a signed `state` binding the connect to (org, user). */
export function signState(state: GitlabConnectState): string {
  const payload = Buffer.from(
    JSON.stringify({ o: state.orgId, u: state.userId, e: Date.now() + STATE_TTL_MS }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Verify + decode a `state` returned by GitLab. Throws `GITLAB_STATE_INVALID`. */
export function verifyState(raw: string): GitlabConnectState {
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) throw new HttpError(400, 'GITLAB_STATE_INVALID');

  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new HttpError(400, 'GITLAB_STATE_INVALID');
  }

  let decoded: { o?: string; u?: string; e?: number };
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(400, 'GITLAB_STATE_INVALID');
  }
  if (!decoded.o || !decoded.u || !decoded.e || decoded.e < Date.now()) {
    throw new HttpError(400, 'GITLAB_STATE_INVALID');
  }
  return { orgId: decoded.o, userId: decoded.u };
}

/**
 * The PKCE verifier for a given `state`, derived rather than stored. Both legs call
 * this with the same state string, so they agree without any server-side session.
 */
export function codeVerifier(state: string): string {
  return createHmac('sha256', stateKey()).update(`pkce:${state}`).digest('base64url');
}

/** The S256 challenge sent on the authorize leg. */
export function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url');
}
