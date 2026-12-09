import { Storage } from '@google-cloud/storage';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './types.js';

export type GcsStoreConfig = {
  bucket: string;
  // Service-account credentials (the JSON key's client_email + private_key).
  clientEmail: string;
  privateKey: string;
  projectId?: string;
  prefix?: string;
};

/**
 * An {@link ObjectStore} over Google Cloud Storage (`@google-cloud/storage`). Uploads
 * stream (no buffering), reads stream back, and presigns V4 signed GET URLs so the
 * browser/trace viewer can fetch an object directly, exactly like the S3 store.
 */
export function createGcsStore(config: GcsStoreConfig): ObjectStore {
  const storage = new Storage({
    projectId: config.projectId,
    credentials: { client_email: config.clientEmail, private_key: normalizePrivateKey(config.privateKey) },
  });
  const bucket = storage.bucket(config.bucket);
  const prefix = config.prefix ? config.prefix.replace(/\/$/, '') + '/' : '';
  const withPrefix = (key: string) => prefix + key;

  return {
    async putObject(opts: { key: string; body: Readable; contentType?: string }) {
      const file = bucket.file(withPrefix(opts.key));
      // resumable:false = single-request upload; the write stream handles large bodies
      // in chunks so memory stays O(1).
      const write = file.createWriteStream({
        resumable: false,
        contentType: opts.contentType ?? 'application/octet-stream',
      });
      await pipeline(opts.body, write);
    },

    async getObject(key: string) {
      const file = bucket.file(withPrefix(key));
      try {
        const [metadata] = await file.getMetadata();
        return {
          body: file.createReadStream() as unknown as Readable,
          contentType: typeof metadata.contentType === 'string' ? metadata.contentType : undefined,
          contentLength: metadata.size != null ? Number(metadata.size) : undefined,
        };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async presignGet(
      key: string,
      opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
    ) {
      const file = bucket.file(withPrefix(key));
      const [url] = await file.getSignedUrl({
        version: 'v4',
        action: 'read',
        expires: Date.now() + (opts.expiresIn ?? 3600) * 1000,
        responseType: opts.contentType,
        responseDisposition: opts.disposition,
      });
      return url;
    },

    async deleteObject(key: string) {
      await bucket.file(withPrefix(key)).delete({ ignoreNotFound: true });
    },

    async configureCors(origins: string[]) {
      const [metadata] = await bucket.getMetadata();
      const existing = metadata.cors ?? [];
      const allowed = new Set(
        existing
          .filter((rule) => (rule.method ?? []).includes('GET'))
          .flatMap((rule) => rule.origin ?? []),
      );
      if (allowed.has('*') || origins.every((origin) => allowed.has(origin))) return;
      await bucket.setCorsConfiguration([
        ...existing,
        {
          origin: origins,
          method: ['GET', 'HEAD'],
          responseHeader: ['Content-Length', 'Content-Range', 'Content-Type', 'Accept-Ranges', 'ETag'],
          maxAgeSeconds: 3600,
        },
      ]);
    },

    async deleteObjects(keys: string[]) {
      if (keys.length === 0) return;
      // GCS has no batch-delete API; delete concurrently and throw if any fail (callers
      // treat cleanup as blocking, matching the S3 store).
      const results = await Promise.allSettled(
        keys.map((k) => bucket.file(withPrefix(k)).delete({ ignoreNotFound: true })),
      );
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length > 0) {
        const first = failed[0] as PromiseRejectedResult;
        throw new Error(
          `GCS deleteObjects failed for ${failed.length} object(s): ${String(first.reason)}`,
        );
      }
    },
  };
}

/**
 * Normalize a pasted GCS service-account private key. When copied out of the JSON key file the
 * `private_key` value carries literal `\n` escapes (not real newlines) and sometimes wrapping
 * quotes; OpenSSL then rejects the PEM with `DECODER routines::unsupported`. Converting the
 * escapes back to newlines makes it parseable, and it's a no-op on an already-correct PEM.
 */
function normalizePrivateKey(key: string): string {
  return key
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\n/g, '\n');
}

/** GCS surfaces a missing object as an ApiError with code 404. */
function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code: unknown }).code === 404;
}
