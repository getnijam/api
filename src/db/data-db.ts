import { eq } from 'drizzle-orm';
import { db } from './client.js';
import type { Db } from './client.js';
import { projects, runs, testExecutions, testAttachments } from './schema/index.js';

/**
 * The data-plane routing seam for BYOC (see plans/BYOC_PLAN.md).
 *
 * Every handler that reads or writes a customer's testing operations (projects,
 * runs, executions, attachments, spec sources, integration settings) must resolve
 * its org first, then query the DB returned by {@link getDataDb} instead of the
 * imported control `db`. Auth, identity, billing, secret keys, and the BYOC config
 * itself stay on the control `db` unconditionally.
 *
 * Phase 0/1: BYOC is off for everyone, so every function here resolves against the
 * single control DB, exactly as before. Phase 2 backs `getDataDb` with a memoized
 * per-org tenant `pg` pool (when the org has BYO-DB active) and backs the resolvers
 * with a control-side routing index; the CALL SITES established now do not change.
 */

/**
 * The database that holds `orgId`'s testing-operations data: the org's own tenant
 * pool when BYO-DB is active, else the shared control DB. Returns the control `db`
 * for every org today (no tenant pools until Phase 2).
 */
export async function getDataDb(_orgId: string): Promise<Db> {
  // Phase 2 will branch on the org's byoc config here and return a tenant pool.
  return db;
}

/**
 * Resolve the owning org for a project id, or null if unknown. Used to pick the
 * project's data DB before touching its testing-operations data.
 *
 * Phase 2: backed by the control-side `projects (id, org_id)` ownership stub. Today:
 * a direct control-DB read (projects still live there while BYOC is off).
 */
export async function resolveOrgForProject(projectId: string): Promise<string | null> {
  const project = await db.query.projects.findFirst({
    where: eq(projects.id, projectId),
    columns: { orgId: true },
  });
  return project?.orgId ?? null;
}

/**
 * Resolve the owning org for a run id, or null if unknown. Flat run routes
 * (`GET /v1/runs/:id`, `/v1/attachments/:id/url`) carry no org anchor, so they
 * route through this. Ingest routes skip it: they resolve org from `secretKey.orgId`.
 *
 * Phase 2: backed by the control-side `runs (id, project_id)` routing stub joined to
 * the project ownership stub. Today: a direct control-DB run -> project read.
 */
export async function resolveOrgForRun(runId: string): Promise<string | null> {
  const run = await db.query.runs.findFirst({
    where: eq(runs.id, runId),
    columns: { projectId: true },
  });
  if (!run) return null;
  return resolveOrgForProject(run.projectId);
}

/**
 * Resolve the owning org for an attachment id, or null if unknown. The flat artifact
 * route (`GET /v1/attachments/:id/url`) carries no org anchor, so it routes through
 * this (attachment -> execution -> run -> project -> org).
 *
 * Phase 2: backed by the control-side routing stubs. Today: a direct control-DB walk.
 */
export async function resolveOrgForAttachment(attachmentId: string): Promise<string | null> {
  const attachment = await db.query.testAttachments.findFirst({
    where: eq(testAttachments.id, attachmentId),
    columns: { executionId: true },
  });
  if (!attachment) return null;
  const execution = await db.query.testExecutions.findFirst({
    where: eq(testExecutions.id, attachment.executionId),
    columns: { runId: true },
  });
  if (!execution) return null;
  return resolveOrgForRun(execution.runId);
}
