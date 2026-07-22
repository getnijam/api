import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { db } from '../db/client.js';
import { evictOrgDataDb } from '../db/data-db.js';
import { orgByocConfigs } from '../db/schema/index.js';
import type { OrgByocConfig } from '../db/schema/index.js';
import { runTenantMigrations, testTenantConnection, TENANT_SCHEMA_VERSION } from '../db/tenant/migrate.js';
import { encryptSecret } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { assertPublicDsn, assertPublicEndpoint } from '../lib/ssrf.js';
import { countOrgProjects } from './org.js';
import { artifactCorsOrigins, buildStore, evictOrgArtifactStore } from './storage.js';
import type { ObjectStore, StorageProvider } from './storage.js';

// BYOC (bring your own cloud) admin config. One row per org in the CONTROL DB holds the
// per-org tenant DSN + storage creds (AES-256-GCM at rest); this service is the only
// writer. BYOC is an all-or-nothing BUNDLE: an org either brings BOTH its own database and
// storage, or uses the fully managed cloud. There is no DB-only or storage-only state.
// See plans/BYOC_PLAN.md.

export type ByocStorageInput = {
  provider?: StorageProvider;
  bucket?: string;
  region?: string;
  endpoint?: string;
  prefix?: string;
  credentials?: Record<string, string>;
};
// `enabled: true` requires BOTH `dsn` and `storage`; `enabled: false` reverts everything to
// managed. Same shape drives the connection test (both are probed).
export type ByocUpdateInput = {
  enabled: boolean;
  dsn?: string;
  storage?: ByocStorageInput;
};
export type ByocSubsystemResult = { ok: boolean; error?: string };
export type ByocTestResult = { db?: ByocSubsystemResult; storage?: ByocSubsystemResult };

/**
 * A non-secret, display-safe summary of a Postgres DSN. Drops the credentials entirely (no
 * username or password), masks the unique leading host label (the endpoint id), and drops the
 * query string, leaving just enough to recognize the database:
 * `postgresql://****.c-3.ap-southeast-1.aws.neon.tech/dbname`. Persisted so the connected-state
 * UI can show which database an org is on without ever returning the secret DSN.
 */
export function redactDsn(dsn: string): string {
  try {
    const u = new URL(dsn);
    // Mask the unique first host label (the endpoint id), keep the provider/region tail.
    const host = u.hostname.includes('.')
      ? `****.${u.hostname.slice(u.hostname.indexOf('.') + 1)}`
      : '****';
    const port = u.port ? `:${u.port}` : '';
    const database = u.pathname && u.pathname !== '/' ? u.pathname : '';
    return `${u.protocol}//${host}${port}${database}`;
  } catch {
    return 'Postgres connection';
  }
}

/** The org's BYOC config row, or null when it has never configured BYOC. */
export async function getByocConfig(orgId: string): Promise<OrgByocConfig | null> {
  const row = await db.query.orgByocConfigs.findFirst({ where: eq(orgByocConfigs.orgId, orgId) });
  return row ?? null;
}

/**
 * Whether the org has bring-your-own-cloud active (its own database and/or storage). A
 * BYOC org keeps its test data in its own cloud, so it is NOT metered, it pays the flat
 * Pro base. Drives the metering waiver at ingest and the billing display.
 */
export async function isByocActive(orgId: string): Promise<boolean> {
  const config = await db.query.orgByocConfigs.findFirst({
    where: eq(orgByocConfigs.orgId, orgId),
    columns: { dbEnabled: true, storageEnabled: true },
  });
  return Boolean(config && (config.dbEnabled || config.storageEnabled));
}

/**
 * Whether an org may enable BYOC: it must have no projects yet (BYOC is set up on a fresh
 * org, we don't migrate existing data) OR already be on BYOC. Surfaced to the UI so it can
 * show "create a new org" instead of a form that would fail. Pass the already-loaded config
 * to skip a re-read.
 */
export async function byocEligible(orgId: string, config: OrgByocConfig | null): Promise<boolean> {
  const active = Boolean(config && (config.dbEnabled || config.storageEnabled));
  if (active) return true;
  return (await countOrgProjects(orgId)) === 0;
}

/**
 * Enabling BYOC moves an org's testing data to its own cloud; to avoid stranding data
 * already stored in the managed control DB / R2, only allow it on an org with no projects
 * yet. (Re-configuring an already-enabled subsystem skips this.) A copy-migration for
 * non-empty orgs is future work.
 */
async function assertOrgEmpty(orgId: string): Promise<void> {
  if ((await countOrgProjects(orgId)) > 0) throw new HttpError(409, 'BYOC_ORG_NOT_EMPTY');
}

/** Put/get/delete a tiny probe object to prove the store is writable + readable. */
async function probeStore(store: ObjectStore): Promise<void> {
  const key = `byoc-connection-test/${randomUUID()}`;
  await store.putObject({
    key,
    body: Readable.from([Buffer.from('nijam-byoc-connection-test')]),
    contentType: 'text/plain',
  });
  try {
    const got = await store.getObject(key);
    if (!got) throw new Error('probe object was not readable after write');
    got.body.destroy(); // drain, we only needed to confirm it exists
  } finally {
    await store.deleteObject(key);
  }
}

/** Build a store from raw storage input, throwing BYOC_INVALID_CONFIG if fields are missing. */
function storeFromInput(input: ByocStorageInput): ObjectStore {
  if (!input.provider || !input.bucket || !input.credentials) {
    throw new HttpError(400, 'BYOC_INVALID_CONFIG');
  }
  return buildStore({
    provider: input.provider,
    bucket: input.bucket,
    region: input.region,
    endpoint: input.endpoint,
    prefix: input.prefix,
    credentials: input.credentials,
  });
}

/**
 * Dry-run connection test for whatever the input provides (DB dsn and/or storage creds),
 * WITHOUT persisting or migrating. Returns a per-subsystem ok/error so the UI can show a
 * "Test connection" result before saving.
 */
export async function testByocConnection(input: ByocUpdateInput): Promise<ByocTestResult> {
  const result: ByocTestResult = {};
  if (input.dsn) {
    try {
      await assertPublicDsn(input.dsn);
      await testTenantConnection(input.dsn);
      result.db = { ok: true };
    } catch (err) {
      result.db = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (input.storage && input.storage.provider) {
    try {
      const store = storeFromInput(input.storage);
      if (input.storage.provider === 's3' && input.storage.endpoint) {
        await assertPublicEndpoint(input.storage.endpoint);
      }
      await probeStore(store);
      result.storage = { ok: true };
    } catch (err) {
      result.storage = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return result;
}

/**
 * Apply a BYOC config change for an org (a BUNDLE, both database + storage) and return the
 * updated row. Enabling requires both a `dsn` and `storage`; it tests + migrates the tenant
 * DB and probes the bucket, and activates BOTH only if both succeed (so an org is never left
 * half-BYOC). Disabling reverts everything to the managed cloud and clears the stored
 * secrets. Secrets are encrypted at rest; caches are evicted so the next request re-resolves.
 */
export async function updateByocConfig(
  orgId: string,
  input: ByocUpdateInput,
): Promise<OrgByocConfig> {
  const existing = await getByocConfig(orgId);
  const wasActive = Boolean(existing?.dbEnabled && existing?.storageEnabled);

  // Disable the whole bundle -> managed. Clears both stored secrets.
  if (!input.enabled) {
    return writeByocConfig(orgId, {
      dbEnabled: false,
      dbStatus: null,
      dbDsnEncrypted: null,
      dbDsnSummary: null,
      dbLastError: null,
      storageEnabled: false,
      storageStatus: null,
      storageCredentialsEncrypted: null,
      storageLastError: null,
    });
  }

  // Enabling is all-or-nothing: both a database and storage are required.
  if (!input.dsn || !input.storage || !input.storage.provider) {
    throw new HttpError(400, 'BYOC_BUNDLE_REQUIRED');
  }
  if (!wasActive) await assertOrgEmpty(orgId);

  // SSRF guards before we connect anywhere.
  await assertPublicDsn(input.dsn);
  const store = storeFromInput(input.storage);
  if (input.storage.provider === 's3' && input.storage.endpoint) {
    await assertPublicEndpoint(input.storage.endpoint);
  }

  // Validate + provision both; if either fails we throw and persist nothing (no half state).
  try {
    await testTenantConnection(input.dsn);
    await runTenantMigrations(input.dsn);
  } catch (err) {
    throw new HttpError(502, 'BYOC_DB_CONNECTION_FAILED', {
      message: err instanceof Error ? err.message : undefined,
    });
  }
  try {
    await probeStore(store);
  } catch (err) {
    throw new HttpError(502, 'BYOC_STORAGE_CONNECTION_FAILED', {
      message: err instanceof Error ? err.message : undefined,
    });
  }

  // Allow the Playwright trace viewer to fetch traces cross-origin. Best-effort: it needs
  // bucket-admin credentials, so an object-scoped key just skips it (traces then need CORS
  // set manually) rather than failing the whole connect.
  try {
    await store.configureCors(artifactCorsOrigins());
  } catch (err) {
    console.error(
      '[nijam] BYOC storage CORS setup failed (set it manually to view traces):',
      err instanceof Error ? err.message : err,
    );
  }

  return writeByocConfig(orgId, {
    dbEnabled: true,
    dbDsnEncrypted: encryptSecret(input.dsn),
    dbDsnSummary: redactDsn(input.dsn),
    dbStatus: 'active',
    dbSchemaVersion: TENANT_SCHEMA_VERSION,
    dbLastCheckedAt: new Date(),
    dbLastError: null,
    storageEnabled: true,
    storageProvider: input.storage.provider,
    storageBucket: input.storage.bucket,
    storageRegion: input.storage.region ?? null,
    storageEndpoint: input.storage.endpoint ?? null,
    storagePrefix: input.storage.prefix ?? null,
    storageCredentialsEncrypted: encryptSecret(JSON.stringify(input.storage.credentials)),
    storageStatus: 'active',
    storageLastError: null,
  });
}

/** Upsert the org's BYOC config row and evict the resolver caches. */
async function writeByocConfig(
  orgId: string,
  set: Partial<typeof orgByocConfigs.$inferInsert>,
): Promise<OrgByocConfig> {
  const values = { orgId, updatedAt: new Date(), ...set } as typeof orgByocConfigs.$inferInsert;
  const [row] = await db
    .insert(orgByocConfigs)
    .values(values)
    .onConflictDoUpdate({ target: orgByocConfigs.orgId, set: values })
    .returning();
  evictOrgDataDb(orgId);
  evictOrgArtifactStore(orgId);
  return row!;
}

/**
 * Disable BYOC entirely for an org (revert to the managed DB + R2) by removing its config
 * row. The customer's data stays in their own cloud, untouched, it is theirs. Caches are
 * evicted so subsequent requests use the managed defaults.
 */
export async function deleteByocConfig(orgId: string): Promise<void> {
  await db.delete(orgByocConfigs).where(eq(orgByocConfigs.orgId, orgId));
  evictOrgDataDb(orgId);
  evictOrgArtifactStore(orgId);
}
