import { createHmac, createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { HttpError } from '../lib/errors.js';
import type { OAuthProvider } from './oauth-config.js';

// The OAuth start/callback routes are unauthenticated. To stop a forged callback
// from completing a login we didn't initiate, the `state` we send to the provider
// is an HMAC-signed, time-boxed token carrying the provider + post-login redirect.
// On return we verify the signature + expiry before trusting anything. Mirrors
// services/slack-state.ts, but keyed by a dedicated OAUTH_STATE_SECRET.

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete the consent dance

export interface OAuthState {
  provider: OAuthProvider;
  /** Same-origin relative path to land on afterwards (validated by safeNext). */
  next: string;
  /** 'login' = sign in / sign up; 'link' = attach this provider to an existing user. */
  mode: 'login' | 'link';
  /** The user to link to (link mode only) — read from the session when the flow began. */
  userId?: string;
}

function stateKey(): Buffer {
  const raw = process.env.OAUTH_STATE_SECRET;
  if (!raw) throw new HttpError(503, 'OAUTH_NOT_CONFIGURED');
  return createHash('sha256').update(`${raw}:auth-oauth-state`).digest();
}

function sign(payload: string): string {
  return createHmac('sha256', stateKey()).update(payload).digest('base64url');
}

/** Allow only a relative, same-origin path (no scheme, no `//`); else fall back to /orgs. */
export function safeNext(next: string | undefined): string {
  if (next && next.startsWith('/') && !next.startsWith('//')) return next;
  return '/orgs';
}

/** Mint a signed `state` for the consent redirect. */
export function signState(state: OAuthState): string {
  const payload = Buffer.from(
    JSON.stringify({
      p: state.provider,
      n: safeNext(state.next),
      m: state.mode,
      u: state.userId,
      x: randomUUID(),
      e: Date.now() + STATE_TTL_MS,
    }),
  ).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** Verify + decode a `state` returned by the provider. Throws on any problem. */
export function verifyState(raw: string): OAuthState {
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) throw new Error('oauth state malformed');

  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error('oauth state signature mismatch');

  let decoded: { p?: string; n?: string; m?: string; u?: string; e?: number };
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw new Error('oauth state unparseable');
  }
  if ((decoded.p !== 'google' && decoded.p !== 'github') || !decoded.e || decoded.e < Date.now()) {
    throw new Error('oauth state invalid or expired');
  }
  return {
    provider: decoded.p,
    next: safeNext(decoded.n),
    mode: decoded.m === 'link' ? 'link' : 'login',
    userId: decoded.u,
  };
}
