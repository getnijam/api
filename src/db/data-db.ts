import { eq } from 'drizzle-orm';
import { db } from './client.js';
import type { Db } from './client.js';
import { projectLocations, runLocations } from './schema/index.js';

/**
 * The database that holds an org's projects, runs and executions. There is one
 * database per instance, so this is always the instance `db`. The per-org signature is
 * left over from bring-your-own-cloud routing and goes away when the call sites are
 * pointed at `db` directly.
 */
export async function getDataDb(_orgId: string): Promise<Db> {
  return db;
}

/**
 * Resolve the owning org for a project id, or null if unknown, via the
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
 * Resolve the owning org for a run id, or null if unknown, via the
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

// --- Routing-stub writers. Written on create so flat routes can resolve the org;
// deleted on delete so the index stays lean. Idempotent (onConflictDoNothing) so ingest
// retries are safe. ---

/** Record a project's owning org in the routing index. */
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
