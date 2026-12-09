import { randomBytes, createHash, createCipheriv, createDecipheriv } from 'node:crypto';

/** Generate a URL-safe random token (raw value, store only its hash). */
export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** sha256 a raw token into the hex string we persist. */
export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

// Reversible secret storage (AES-256-GCM), for secrets we must use later, not
// just compare (e.g. the Slack bot token, a user's TOTP shared secret). Hashes are
// one-way and unsuitable here. The key comes from SECRET_ENCRYPTION_KEY (preferred) or
// the legacy SLACK_TOKEN_ENCRYPTION_KEY (32 bytes, base64), both decode to the same
// key, so existing Slack blobs keep working. Read lazily so importing this module has
// no env side effects and the server boots without it.
/**
 * The raw `SECRET_ENCRYPTION_KEY` (or the older `SLACK_TOKEN_ENCRYPTION_KEY`), or null
 * when neither is set. The one place the two names are read, so every feature that
 * needs the key accepts both.
 */
export function secretEncryptionKey(): string | null {
  const raw = process.env.SECRET_ENCRYPTION_KEY ?? process.env.SLACK_TOKEN_ENCRYPTION_KEY;
  return raw && raw.trim() !== '' ? raw : null;
}

function encryptionKey(): Buffer {
  const raw = secretEncryptionKey();
  if (!raw) throw new Error('SECRET_ENCRYPTION_KEY (or SLACK_TOKEN_ENCRYPTION_KEY) is not set');
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error('SECRET_ENCRYPTION_KEY must decode to 32 bytes (base64 of a 256-bit key)');
  }
  return key;
}

/**
 * Encrypt a secret for storage. Returns `iv:tag:ciphertext` (all base64). Pairs
 * with {@link decryptSecret}. Never log the plaintext or the returned blob.
 */
/** Throws when the encryption key is missing or malformed. For boot-time checks. */
export function assertEncryptionKey(): void {
  encryptionKey();
}

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12); // 96-bit nonce (GCM standard)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

/** Decrypt a blob produced by {@link encryptSecret}. Throws if tampered/invalid. */
export function decryptSecret(blob: string): string {
  const [ivB64, tagB64, dataB64] = blob.split(':');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('Malformed encrypted secret');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}
