import { eq } from 'drizzle-orm';
import { db } from './client.js';
import type { Db } from './client.js';
import { orgByocConfigs, projectLocations, runLocations } from './schema/index.js';
import { decryptSecret } from '../lib/crypto.js';
import { getTenantDb } from './tenant/pool.js';

/**
 * The data-plane routing seam for BYOC (see plans/BYOC_PLAN.md).
 *
 * Every handler that reads or writes a customer's testing operations (projects, runs,
 * executions, attachments, spec sources, integration settings) resolves its org first,
 * then queries the DB returned by {@link getDataDb} instead of the imported control `db`.
 * Auth, identity, billing, secret keys, and the BYOC config itself stay on `db`.
 *
 * An org with BYO-DB active has its testing-operations data in its own Postgres; every
 * other org keeps it in the shared control DB. The org for a request comes from
 * `secretKey.orgId` (ingest / read key), the accessed project's `.orgId`, or the
 * control-side routing stubs via {@link resolveOrgForProject} / {@link resolveOrgForRun}.
 */

// Resolving the org's data DSN on every request would be a control-DB read per call, so
// cache the resolution briefly. Explicit eviction (evictOrgDataDb) handles config changes;
// the TTL is a backstop so a stale entry self-heals within a minute.
const CONFIG_TTL_MS = 60_000;
type DsnCacheEntry = { dsn: string | null; at: number };
const dsnCache = new Map<string, DsnCacheEntry>();

/** Resolve (and cache) the org's tenant data DSN, or null when it uses the control DB. */
async function resolveDataDsn(orgId: string): Promise<string | null> {
  const cached = dsnCache.get(orgId);
  if (cached && Date.now() - cached.at < CONFIG_TTL_MS) return cached.dsn;

  const config = await db.query.orgByocConfigs.findFirst({
    where: eq(orgByocConfigs.orgId, orgId),
    columns: { dbEnabled: true, dbStatus: true, dbDsnEncrypted: true },
  });
  // Route to the tenant DB only once BYO-DB is fully provisioned (enabled + active +
  // has a DSN). During setup (pending/error) the org's data still lives in the control DB.
  const active =
    config?.dbEnabled && config.dbStatus === 'active' && Boolean(config.dbDsnEncrypted);
  const dsn = active ? decryptSecret(config!.dbDsnEncrypted!) : null;
  dsnCache.set(orgId, { dsn, at: Date.now() });
  return dsn;
}

/**
 * The database that holds `orgId`'s testing-operations data: the org's own tenant pool
 * when BYO-DB is active, else the shared control DB.
 */
export async function getDataDb(orgId: string): Promise<Db> {
  const dsn = await resolveDataDsn(orgId);
  return dsn ? getTenantDb(dsn) : db;
}

/**
 * Forget the cached DSN resolution for an org so the next {@link getDataDb} re-reads the
 * config. Call after a BYOC config change (enable/disable/rotate DSN).
 */
export function evictOrgDataDb(orgId: string): void {
  dsnCache.delete(orgId);
}

/**
 * Resolve the owning org for a project id, or null if unknown, via the control-side
 * `project_locations` routing stub (written on project create).
 */
export async function resolveOrgForProject(projectId: string): Promise<string | null> {
  const loc = await db.query.projectLocations.findFirst({
    where: eq(projectLocations.projectId, projectId),
    columns: { orgId: true },
  });
  return loc?.orgId ?? null;
}

/**
 * Resolve the owning org for a run id, or null if unknown, via the control-side
 * `run_locations` routing stub (written on run create). Flat run routes
 * (`GET /v1/runs/:id`) route through this; ingest routes use `secretKey.orgId`.
 */
export async function resolveOrgForRun(runId: string): Promise<string | null> {
  const loc = await db.query.runLocations.findFirst({
    where: eq(runLocations.runId, runId),
    columns: { orgId: true },
  });
  return loc?.orgId ?? null;
}

// --- Routing-stub writers (control DB). Written on create so flat routes can resolve
// the org; deleted on delete so the index stays lean. Idempotent (onConflictDoNothing)
// so ingest retries are safe. See plans/BYOC_PLAN.md. ---

/** Record a project's owning org in the control-side routing index. */
export async function recordProjectLocation(projectId: string, orgId: string): Promise<void> {
  await db.insert(projectLocations).values({ projectId, orgId }).onConflictDoNothing();
}

/** Record a run's owning org (+ project, for project-scoped cleanup) in the routing index. */
export async function recordRunLocation(
  runId: string,
  projectId: string,
  orgId: string,
): Promise<void> {
  await db.insert(runLocations).values({ runId, projectId, orgId }).onConflictDoNothing();
}

/** Drop a project's routing row and every run routing row under it (on project delete). */
export async function deleteProjectLocation(projectId: string): Promise<void> {
  await db.delete(runLocations).where(eq(runLocations.projectId, projectId));
  await db.delete(projectLocations).where(eq(projectLocations.projectId, projectId));
}

/** Drop a single run's routing row (on run delete). */
export async function deleteRunLocation(runId: string): Promise<void> {
  await db.delete(runLocations).where(eq(runLocations.runId, runId));
}
