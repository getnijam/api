import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject, deleteProjectLocation } from '../../db/data-db.js';
import { projects, runs, testExecutions, testAttachments } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { getArtifactStore } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';

const OkResponse = z.object({ ok: z.literal(true) }).openapi('ProjectDeletedResponse');

const deleteProjectRoute = createRoute({
  method: 'delete',
  path: '/v1/projects/{id}',
  operationId: 'deleteProject',
  tags: ['projects'],
  summary: 'Delete a project and all its runs (admin only)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Deleted' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
    502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Stored files could not be removed' },
  },
});

export function registerDeleteProject(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteProjectRoute, async (c) => {
    const { id } = c.req.valid('param');
    // Resolve the owning org from the control-side routing stub (the project row itself
    // lives in the org's data DB under BYOC). Missing stub → 404 (anti-enumeration).
    const orgId = await resolveOrgForProject(id);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, orgId);
    if (!member) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    // Only admins can delete a project.
    if (member.role !== 'admin') return c.json(apiError('FORBIDDEN'), 403);
    const dataDb = await getDataDb(orgId);

    // Every stored artifact (trace/screenshot/video) for the project, joined
    // attachment → execution → run. Spec sources live inline in the DB.
    const assets = await dataDb
      .select({ objectKey: testAttachments.objectKey })
      .from(testAttachments)
      .innerJoin(testExecutions, eq(testExecutions.id, testAttachments.executionId))
      .innerJoin(runs, eq(runs.id, testExecutions.runId))
      .where(eq(runs.projectId, id));

    // Purge R2 first and abort if it fails, so we never delete the DB rows while
    // their objects linger orphaned in storage. May take a while for big projects.
    const store = await getArtifactStore(orgId);
    try {
      await store.deleteObjects(assets.map((a) => a.objectKey));
    } catch (err) {
      console.error('[nijam] project R2 cleanup failed:', err);
      Sentry.captureException(err);
      throw new HttpError(502, 'ASSET_DELETE_FAILED');
    }

    // Runs → executions → attachments → spec_sources cascade via their FKs.
    await dataDb.delete(projects).where(eq(projects.id, id));
    // Drop the control-side routing stubs (the project and its runs are gone).
    await deleteProjectLocation(id);
    c.get('log').info({ event: 'project.deleted', projectId: id, userId: c.get('user').id }, 'project deleted');
    return c.json({ ok: true as const }, 200);
  });
}
