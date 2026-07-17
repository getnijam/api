import { createRoute, z } from '@hono/zod-openapi';
import { asc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForRun } from '../../db/data-db.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { accessorAllowsProject } from '../../services/read-access.js';
import { buildRunTimeline } from '../../services/run-timeline.js';
import type { AppEnv } from '../../lib/types.js';
import { RunTimelineResponse } from './schemas.js';

const getRunTimelineRoute = createRoute({
  method: 'get',
  path: '/v1/runs/{id}/timeline',
  operationId: 'getRunTimeline',
  tags: ['runs'],
  summary: 'Get a run as a per-spec-file timeline, grouped by browser project and shard',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: RunTimelineResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerGetRunTimeline(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getRunTimelineRoute, async (c) => {
    const { id } = c.req.valid('param');
    // Flat run route: resolve the owning org (control) before touching run data.
    // Missing → 404 (anti-enumeration).
    const orgId = await resolveOrgForRun(id);
    if (!orgId) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const run = await dataDb.query.runs.findFirst({
      where: eq(runs.id, id),
      with: { project: true },
    });
    // Missing OR outside the caller's access -> 404 (anti-enumeration).
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    if (!(await accessorAllowsProject(c, run.project))) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }

    const executions = await dataDb.query.testExecutions.findMany({
      where: eq(testExecutions.runId, id),
      orderBy: [asc(testExecutions.startedAt)],
    });

    return c.json(buildRunTimeline(executions, run), 200);
  });
}
