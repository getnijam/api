import { randomInt } from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import { hashToken } from '../lib/crypto.js';

// TOTP parameters. SHA1 / 6 digits / 30s is the universal default every authenticator
// app (Google Authenticator, 1Password, Authy, …) supports — don't change without a
// migration, or existing enrollments break.
const ISSUER = 'Nijam';
const BACKUP_CODE_COUNT = 10;
// base32 alphabet minus easily-confused chars (0/O, 1/I, 8/B) for human-typed codes.
const BACKUP_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A fresh random TOTP secret as a base32 string (what we store, encrypted). */
export function generateSecret(): string {
  return new Secret().base32;
}

/** Build an `otpauth://` URI for the QR code / manual entry, labelled with the email. */
export function otpauthUri(email: string, secretBase32: string): string {
  return new TOTP({
    issuer: ISSUER,
    label: email,
    secret: Secret.fromBase32(secretBase32),
  }).toString();
}

/**
 * Verify a 6-digit TOTP `token` against the secret. `window: 1` accepts the adjacent
 * 30s steps to tolerate clock drift. Returns true on a match.
 */
export function verifyTotp(secretBase32: string, token: string): boolean {
  const totp = new TOTP({ issuer: ISSUER, secret: Secret.fromBase32(secretBase32) });
  // validate() returns the time-step delta on success, or null on failure.
  return totp.validate({ token: token.replace(/\s/g, ''), window: 1 }) !== null;
}

/** Normalize a user-typed backup code (case/format-insensitive) before hashing. */
export function normalizeBackupCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** One random backup code formatted `XXXX-XXXX` for readability. */
function makeBackupCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) raw += BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/**
 * Generate a fresh set of recovery codes. Returns the plaintext codes (shown to the
 * user exactly once) alongside their sha256 hashes (what we persist). Pair the hashes
 * with {@link normalizeBackupCode} + {@link hashToken} when checking a code on login.
 */
export function generateBackupCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, makeBackupCode);
  const hashes = codes.map((c) => hashToken(normalizeBackupCode(c)));
  return { codes, hashes };
}

/** sha256 of a normalized backup code — the value stored in `code_hash`. */
export function hashBackupCode(code: string): string {
  return hashToken(normalizeBackupCode(code));
}
