import { randomBytes, createHash } from 'node:crypto';

/** Generate a URL-safe random token (raw value — store only its hash). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** sha256 a raw token into the hex string we persist. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}
