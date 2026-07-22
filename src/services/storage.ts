import { eq } from 'drizzle-orm';
import type { Readable } from 'node:stream';
import { db } from '../db/client.js';
import { orgByocConfigs } from '../db/schema/index.js';
import type { OrgByocConfig } from '../db/schema/index.js';
import { decryptSecret } from '../lib/crypto.js';
import type { ObjectStore } from './storage/types.js';
import { getManagedR2Store, createS3Store } from './storage/s3-store.js';
import { createGcsStore } from './storage/gcs-store.js';
import { createAzureStore } from './storage/azure-store.js';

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

/**
 * Browser origins allowed to fetch artifacts cross-origin. The Playwright trace viewer
 * (`trace.playwright.dev`) reads trace bytes via CORS-enforced `fetch()`, and the dashboard
 * may fetch artifacts for download, so both need to be allow-listed on a BYOC bucket. Mirrors
 * the managed R2 CORS policy (scripts/setup-r2-cors.ts).
 */
export function artifactCorsOrigins(): string[] {
  const origins = ['https://trace.playwright.dev'];
  const web = process.env.WEB_URL?.replace(/\/+$/, '');
  if (web) origins.push(web);
  return origins;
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

export type StorageProvider = 's3' | 'gcs' | 'azure';

/** Plaintext inputs to build a BYOC artifact store (from a request or a decrypted row). */
export type StorageBuildParams = {
  provider: StorageProvider;
  bucket: string;
  region?: string | null;
  endpoint?: string | null;
  prefix?: string | null;
  credentials: Record<string, string>;
};

/**
 * Build an {@link ObjectStore} for a provider from PLAINTEXT params. Shared by
 * {@link buildStoreFromConfig} (which decrypts a stored row) and the BYOC connection
 * test (which has the raw creds from the request). Throws if required fields are missing.
 */
export function buildStore(p: StorageBuildParams): ObjectStore {
  const prefix = p.prefix ?? undefined;
  if (p.provider === 's3') {
    return createS3Store({
      endpoint: p.endpoint ?? undefined,
      region: p.region ?? undefined,
      bucket: p.bucket,
      accessKeyId: required(p.credentials.accessKeyId, 'accessKeyId'),
      secretAccessKey: required(p.credentials.secretAccessKey, 'secretAccessKey'),
      forcePathStyle: true,
      prefix,
    });
  }
  if (p.provider === 'gcs') {
    return createGcsStore({
      bucket: p.bucket,
      clientEmail: required(p.credentials.clientEmail, 'clientEmail'),
      privateKey: required(p.credentials.privateKey, 'privateKey'),
      projectId: p.credentials.projectId,
      prefix,
    });
  }
  return createAzureStore({
    container: p.bucket,
    accountName: required(p.credentials.accountName, 'accountName'),
    accountKey: required(p.credentials.accountKey, 'accountKey'),
    prefix,
  });
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new Error(`BYOC storage credential '${name}' is missing`);
  return value;
}

/**
 * Build an {@link ObjectStore} from a stored BYOC config row (provider + bucket/region/
 * endpoint/prefix columns + the decrypted, provider-specific creds JSON). Used by
 * {@link getArtifactStore}. Throws if the config is incomplete or the creds are malformed.
 */
export function buildStoreFromConfig(config: OrgByocConfig): ObjectStore {
  if (!config.storageProvider || !config.storageBucket || !config.storageCredentialsEncrypted) {
    throw new Error('BYOC storage config is incomplete (provider/bucket/credentials)');
  }
  return buildStore({
    provider: config.storageProvider,
    bucket: config.storageBucket,
    region: config.storageRegion,
    endpoint: config.storageEndpoint,
    prefix: config.storagePrefix,
    credentials: JSON.parse(decryptSecret(config.storageCredentialsEncrypted)) as Record<string, string>,
  });
}

// Resolving + building the org's store on every artifact op would be a control-DB read
// plus a fresh SDK client each time, so cache the resolved store briefly (null = managed).
// evictOrgArtifactStore clears it on a config change; the TTL is a self-healing backstop.
const STORE_TTL_MS = 60_000;
type StoreCacheEntry = { store: ObjectStore | null; at: number };
const storeCache = new Map<string, StoreCacheEntry>();

/**
 * The store that holds `orgId`'s test artifacts: the org's own bucket when BYO-storage
 * is active, else the managed R2 store. Only becomes non-managed once an org's BYOC
 * storage config is active (Phase 4 config API), so behavior is unchanged for everyone
 * today. See plans/BYOC_PLAN.md.
 */
export async function getArtifactStore(orgId: string): Promise<ObjectStore> {
  const cached = storeCache.get(orgId);
  if (cached && Date.now() - cached.at < STORE_TTL_MS) return cached.store ?? getManagedR2Store();

  const config = await db.query.orgByocConfigs.findFirst({
    where: eq(orgByocConfigs.orgId, orgId),
  });
  const active = config?.storageEnabled && config.storageStatus === 'active';
  const store = active ? buildStoreFromConfig(config!) : null;
  storeCache.set(orgId, { store, at: Date.now() });
  return store ?? getManagedR2Store();
}

/**
 * Forget the cached store for an org so the next {@link getArtifactStore} re-reads the
 * config. Call after a BYOC storage config change (enable/disable/rotate creds).
 */
export function evictOrgArtifactStore(orgId: string): void {
  storeCache.delete(orgId);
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
