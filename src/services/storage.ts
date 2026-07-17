import type { Readable } from 'node:stream';
import type { ObjectStore } from './storage/types.js';
import { getManagedR2Store } from './storage/s3-store.js';

export type { ObjectStore } from './storage/types.js';

// ---------------------------------------------------------------------------
// Object keys (pure; identical across every store, only the bucket differs).
// ---------------------------------------------------------------------------

/** Object key for an execution artifact: artifacts/<runId>/<executionId>/<attachmentId> */
export function artifactKey(runId: string, executionId: string, attachmentId: string): string {
  return `artifacts/${runId}/${executionId}/${attachmentId}`;
}

/** Object key for an org logo. */
export function orgLogoKey(orgId: string): string {
  return `org-logos/${orgId}`;
}

/** Object key for a user's avatar. */
export function userAvatarKey(userId: string): string {
  return `user-avatars/${userId}`;
}

// ---------------------------------------------------------------------------
// Store resolution.
// ---------------------------------------------------------------------------

/**
 * The managed R2 store. Holds avatars, org logos, and every artifact for orgs
 * without BYO-storage. Identity/control assets ALWAYS use this store.
 */
export function getManagedStore(): ObjectStore {
  return getManagedR2Store();
}

/**
 * The store that holds `orgId`'s test artifacts: the org's own bucket when
 * BYO-storage is active, else the managed R2 store. Returns the managed store for
 * every org today (no tenant stores until Phase 3); the call sites established now
 * do not change when tenant stores land. See plans/BYOC_PLAN.md.
 */
export async function getArtifactStore(_orgId: string): Promise<ObjectStore> {
  // Phase 3 will branch on the org's byoc storage config and return an S3/GCS/Azure store.
  return getManagedR2Store();
}

// ---------------------------------------------------------------------------
// Managed-store convenience wrappers.
//
// Avatars, org logos, and billing assets are control-plane and always live in the
// managed store, so these keep the original module-function ergonomics and are NOT
// BYOC-routed. Artifact routes must instead resolve a per-org store via
// getArtifactStore(orgId) and call methods on it.
// ---------------------------------------------------------------------------

export function presignGet(
  key: string,
  opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
): Promise<string> {
  return getManagedR2Store().presignGet(key, opts);
}

export function putObject(opts: {
  key: string;
  body: Readable;
  contentType?: string;
}): Promise<void> {
  return getManagedR2Store().putObject(opts);
}

export function getObject(
  key: string,
): Promise<{ body: Readable; contentType?: string; contentLength?: number } | null> {
  return getManagedR2Store().getObject(key);
}

export function deleteObject(key: string): Promise<void> {
  return getManagedR2Store().deleteObject(key);
}

export function deleteObjects(keys: string[]): Promise<void> {
  return getManagedR2Store().deleteObjects(keys);
}
