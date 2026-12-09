import type { Readable } from 'node:stream';

/**
 * Provider-agnostic object storage. An instance uses one store, chosen with
 * `STORAGE_PROVIDER`: the S3 API (AWS S3, Cloudflare R2, MinIO), Google Cloud Storage,
 * or Azure Blob. Test artifacts, avatars, org logos and feedback screenshots all live
 * in it. See `services/storage.ts`.
 */
export interface ObjectStore {
  /** Stream a body to storage; implementations handle multipart so memory stays O(1). */
  putObject(opts: { key: string; body: Readable; contentType?: string }): Promise<void>;

  /** Fetch an object stream + metadata; null when the key is missing. */
  getObject(
    key: string,
  ): Promise<{ body: Readable; contentType?: string; contentLength?: number } | null>;

  /**
   * Presign a short-lived GET URL so a private object can be loaded directly by the
   * browser (inline `<img>`/`<video>`, trace as a download) without our session cookie.
   */
  presignGet(
    key: string,
    opts?: { expiresIn?: number; contentType?: string; disposition?: string },
  ): Promise<string>;

  /** Delete an object (no-op if already gone). */
  deleteObject(key: string): Promise<void>;

  /** Delete many objects; throws if any deletion fails (callers treat cleanup as blocking). */
  deleteObjects(keys: string[]): Promise<void>;

  /**
   * Make sure the given browser origins may fetch objects cross-origin (GET/HEAD). The
   * Playwright trace viewer reads trace bytes via `fetch()`, which is CORS-enforced, so
   * traces do not open without it. Additive: existing rules are kept and nothing is
   * written when the origins are already allowed. Needs bucket-admin credentials (a
   * level above the object read/write used at runtime); callers treat it as best-effort.
   */
  configureCors(origins: string[]): Promise<void>;
}
