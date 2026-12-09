import { createHmac, createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../lib/errors.js';
import { secretEncryptionKey } from '../lib/crypto.js';

// The OAuth callback (`GET /v1/integrations/slack/callback`) is the only
// unauthenticated route in the app. To stop a forged callback from binding a
// Slack workspace to an attacker-chosen org, the `state` we send to Slack is an
// HMAC-signed, time-boxed token carrying who initiated the install. On return we
// verify the signature + expiry AND re-assert the user is still an org admin.

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete the OAuth dance

export interface SlackOAuthState {
  orgId: string;
  userId: string;
}

// Domain-separated HMAC key derived from the token encryption secret, so we don't
// reuse the raw AES key bytes for signing. Lazy, never read at import time.
function stateKey(): Buffer {
  const raw = secretEncryptionKey();
  if (!raw) throw new HttpError(503, 'SLACK_NOT_CONFIGURED');
  return createHash('sha256').update(`${raw}:slack-oauth-state`).digest();
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

/** Mint a signed `state` for the Slack consent redirect. */
export function signState(state: SlackOAuthState): string {
  const payload = Buffer.from(
    JSON.stringify({ o: state.orgId, u: state.userId, e: Date.now() + STATE_TTL_MS }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Verify + decode a `state` returned by Slack. Throws `SLACK_STATE_INVALID` on any problem. */
export function verifyState(raw: string): SlackOAuthState {
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) throw new HttpError(400, 'SLACK_STATE_INVALID');

  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(400, 'SLACK_STATE_INVALID');

  let decoded: { o?: string; u?: string; e?: number };
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(400, 'SLACK_STATE_INVALID');
  }
  if (!decoded.o || !decoded.u || !decoded.e || decoded.e < Date.now()) {
    throw new HttpError(400, 'SLACK_STATE_INVALID');
  }
  return { orgId: decoded.o, userId: decoded.u };
}
