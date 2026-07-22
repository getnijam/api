import type { Readable } from 'node:stream';

/**
 * Provider-agnostic object storage. The managed default is Cloudflare R2 (S3 API);
 * a BYOC org's artifacts may instead live in AWS S3 / any S3-compatible endpoint,
 * Google Cloud Storage, or Azure Blob, each implementing this interface. Artifact
 * routes resolve a store via `getArtifactStore(orgId)`; avatars/org-logos always use
 * the managed store. See plans/BYOC_PLAN.md.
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
   * Allow the given browser origins to fetch objects cross-origin (GET/HEAD). The Playwright
   * trace viewer reads trace bytes via `fetch()`, which is CORS-enforced, so a BYOC bucket
   * needs this policy for traces to open. Requires bucket-admin credentials (a level above the
   * object read/write used at runtime); callers treat it as best-effort.
   */
  configureCors(origins: string[]): Promise<void>;
}
