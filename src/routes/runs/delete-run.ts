import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForRun, deleteRunLocation } from '../../db/data-db.js';
import { runs, testExecutions, testAttachments } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { getArtifactStore } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';

const OkResponse = z.object({ ok: z.literal(true) }).openapi('RunDeletedResponse');

const deleteRunRoute = createRoute({
  method: 'delete',
  path: '/v1/runs/{id}',
  operationId: 'deleteRun',
  tags: ['runs'],
  summary: 'Delete a run and all its executions and artifacts (admin only)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Deleted' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
    502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Stored files could not be removed' },
  },
});

export function registerDeleteRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteRunRoute, async (c) => {
    const { id } = c.req.valid('param');
    const orgId = await resolveOrgForRun(id);
    if (!orgId) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const run = await dataDb.query.runs.findFirst({ where: eq(runs.id, id), with: { project: true } });
    // Missing OR not-a-member of the project's org → 404 (anti-enumeration).
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, run.project.orgId);
    if (!member) return c.json(apiError('RUN_NOT_FOUND'), 404);
    // Only admins can delete a run.
    if (member.role !== 'admin') return c.json(apiError('FORBIDDEN'), 403);

    // Every stored artifact (trace/screenshot/video) belonging to this run's executions.
    const assets = await dataDb
      .select({ objectKey: testAttachments.objectKey })
      .from(testAttachments)
      .innerJoin(testExecutions, eq(testExecutions.id, testAttachments.executionId))
      .where(eq(testExecutions.runId, id));

    // Purge stored artifacts first; abort if it fails so we never orphan objects.
    const store = await getArtifactStore(run.project.orgId);
    try {
      await store.deleteObjects(assets.map((a) => a.objectKey));
    } catch (err) {
      console.error('[nijam] run R2 cleanup failed:', err);
      Sentry.captureException(err);
      throw new HttpError(502, 'ASSET_DELETE_FAILED');
    }

    // executions → attachments, plus spec_sources, cascade via their FKs.
    await dataDb.delete(runs).where(eq(runs.id, id));
    // Drop the control-side routing stub (its run is gone).
    await deleteRunLocation(id);
    c.get('log').info({ event: 'run.deleted', runId: id, userId: c.get('user').id }, 'run deleted');
    return c.json({ ok: true as const }, 200);
  });
}
