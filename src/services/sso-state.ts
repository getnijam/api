import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { encryptSecret, decryptSecret } from '../lib/crypto.js';
import { safeNext } from './oauth-state.js';

// The SSO start/callback routes are unauthenticated. The `state` round-trips through
// the IdP and the browser, so unlike the social-login HMAC state we **encrypt** it
// (AES-256-GCM via lib/crypto, keyed by SECRET_ENCRYPTION_KEY): it must stay
// confidential because it carries the PKCE `code_verifier`. GCM also authenticates it,
// so a forged/tampered state fails to decrypt. Stateless — nothing stored server-side.

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete the consent dance

export interface SsoState {
  /** The org SSO connection this flow belongs to. */
  connectionId: string;
  /** Same-origin relative path to land on afterwards (validated by safeNext). */
  next: string;
  /** PKCE code_verifier — replayed at the token exchange. Kept secret via encryption. */
  verifier: string;
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

/** Generate a PKCE verifier + its S256 challenge. */
export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/** Encrypt a `state` for the consent redirect. */
export function signSsoState(state: SsoState): string {
  return encryptSecret(
    JSON.stringify({
      c: state.connectionId,
      n: safeNext(state.next),
      v: state.verifier,
      j: randomUUID(),
      e: Date.now() + STATE_TTL_MS,
    }),
  );
}

/** Decrypt + validate a `state` returned by the IdP. Throws on tamper/expiry. */
export function verifySsoState(raw: string): SsoState {
  const decoded = JSON.parse(decryptSecret(raw)) as {
    c?: string;
    n?: string;
    v?: string;
    e?: number;
  };
  if (!decoded.c || !decoded.v || !decoded.e || decoded.e < Date.now()) {
    throw new Error('sso state invalid or expired');
  }
  return { connectionId: decoded.c, next: safeNext(decoded.n), verifier: decoded.v };
}
