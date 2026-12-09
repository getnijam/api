import type { Readable } from 'node:stream';
import { ConfigError, envString } from '../lib/env.js';
import type { ObjectStore } from './storage/types.js';
import { createS3Store } from './storage/s3-store.js';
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
 * (`trace.playwright.dev`) reads trace bytes via CORS-enforced `fetch()`, and the
 * dashboard may fetch artifacts for download, so both are allow-listed on the bucket.
 */
export function artifactCorsOrigins(): string[] {
  const origins = ['https://trace.playwright.dev'];
  const web = process.env.WEB_URL?.replace(/\/+$/, '');
  if (web) origins.push(web);
  return origins;
}

// ---------------------------------------------------------------------------
// The instance store, chosen once with STORAGE_PROVIDER.
// ---------------------------------------------------------------------------

export type StorageProvider = 's3' | 'gcs' | 'azure';

export type StorageConfig =
  | {
      provider: 's3';
      endpoint?: string;
      publicEndpoint?: string;
      region?: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      forcePathStyle: boolean;
      prefix?: string;
    }
  | {
      provider: 'gcs';
      bucket: string;
      clientEmail: string;
      privateKey: string;
      projectId?: string;
      prefix?: string;
    }
  | {
      provider: 'azure';
      container: string;
      accountName: string;
      accountKey: string;
      prefix?: string;
    };

/** Build an {@link ObjectStore} for a provider. */
export function buildStore(config: StorageConfig): ObjectStore {
  if (config.provider === 's3') return createS3Store(config);
  if (config.provider === 'gcs') return createGcsStore(config);
  return createAzureStore(config);
}

/** Collects required variables so one error names everything that is missing. */
function requiredEnv(missing: string[]) {
  // `names` are alternatives in order of preference (`S3_BUCKET`, then the older `R2_BUCKET`).
  return (...names: string[]): string => {
    for (const name of names) {
      const value = envString(name);
      if (value !== null) return value;
    }
    missing.push(names[0]!);
    return '';
  };
}

function readS3ForcePathStyle(): boolean {
  const raw = envString('S3_FORCE_PATH_STYLE');
  if (raw === null || raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigError(`S3_FORCE_PATH_STYLE must be "true" or "false", got "${raw}".`);
}

function readStorageConfig(): StorageConfig {
  const provider = envString('STORAGE_PROVIDER') ?? 's3';
  const prefix = envString('STORAGE_PREFIX') ?? undefined;
  const missing: string[] = [];
  const need = requiredEnv(missing);
  let config: StorageConfig;

  if (provider === 's3') {
    // The `R2_*` names predate `STORAGE_PROVIDER` and keep working as a fallback.
    config = {
      provider,
      endpoint: envString('S3_ENDPOINT') ?? envString('R2_ENDPOINT') ?? undefined,
      publicEndpoint: envString('S3_PUBLIC_ENDPOINT') ?? undefined,
      region: envString('S3_REGION') ?? undefined,
      bucket: need('S3_BUCKET', 'R2_BUCKET'),
      accessKeyId: need('S3_ACCESS_KEY_ID', 'R2_ACCESS_KEY_ID'),
      secretAccessKey: need('S3_SECRET_ACCESS_KEY', 'R2_SECRET_ACCESS_KEY'),
      forcePathStyle: readS3ForcePathStyle(),
      prefix,
    };
  } else if (provider === 'gcs') {
    config = {
      provider,
      bucket: need('GCS_BUCKET'),
      clientEmail: need('GCS_CLIENT_EMAIL'),
      privateKey: need('GCS_PRIVATE_KEY'),
      projectId: envString('GCS_PROJECT_ID') ?? undefined,
      prefix,
    };
  } else if (provider === 'azure') {
    config = {
      provider,
      container: need('AZURE_STORAGE_CONTAINER'),
      accountName: need('AZURE_STORAGE_ACCOUNT'),
      accountKey: need('AZURE_STORAGE_KEY'),
      prefix,
    };
  } else {
    throw new ConfigError(
      `STORAGE_PROVIDER must be "s3", "gcs" or "azure", got "${provider}".`,
    );
  }

  if (missing.length > 0) {
    throw new ConfigError(
      `Storage (STORAGE_PROVIDER=${provider}) is missing ${missing.join(', ')}.`,
    );
  }
  return config;
}

let cachedConfig: StorageConfig | undefined;

/** The storage settings from env. Throws `ConfigError` when incomplete, so call it at boot. */
export function storageConfig(): StorageConfig {
  cachedConfig ??= readStorageConfig();
  return cachedConfig;
}

let instanceStore: ObjectStore | undefined;

/** The one store of this instance, built on first use (the SDK client is lazy, the config check is not). */
export function getInstanceStore(): ObjectStore {
  instanceStore ??= buildStore(storageConfig());
  return instanceStore;
}

/**
 * The store that holds an org's test artifacts: always the instance store. The per-org
 * signature is left over from bring-your-own-cloud routing.
 */
export async function getArtifactStore(_orgId: string): Promise<ObjectStore> {
  return getInstanceStore();
}

/** Allow the trace viewer and the dashboard to fetch artifacts. Best-effort, called at boot. */
export async function ensureArtifactCors(): Promise<void> {
  await getInstanceStore().configureCors(artifactCorsOrigins());
}

// ---------------------------------------------------------------------------
// Convenience wrappers over the instance store (avatars, org logos, feedback).
// ---------------------------------------------------------------------------

export function presignGet(
  key: string,
  opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
): Promise<string> {
  return getInstanceStore().presignGet(key, opts);
}

export function putObject(opts: {
  key: string;
  body: Readable;
  contentType?: string;
}): Promise<void> {
  return getInstanceStore().putObject(opts);
}

export function getObject(
  key: string,
): Promise<{ body: Readable; contentType?: string; contentLength?: number } | null> {
  return getInstanceStore().getObject(key);
}

export function deleteObject(key: string): Promise<void> {
  return getInstanceStore().deleteObject(key);
}

export function deleteObjects(keys: string[]): Promise<void> {
  return getInstanceStore().deleteObjects(keys);
}
