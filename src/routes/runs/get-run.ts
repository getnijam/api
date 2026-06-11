import { createRoute, z } from '@hono/zod-openapi';
import { asc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { accessorAllowsProject } from '../../services/read-access.js';
import { buildRunDetail } from '../../services/run-detail.js';
import type { AppEnv } from '../../lib/types.js';
import { RunDetailResponse, serializeRun } from './schemas.js';

const getRunRoute = createRoute({
  method: 'get',
  path: '/v1/runs/{id}',
  operationId: 'getRun',
  tags: ['runs'],
  summary: 'Get a run with its per-spec-file breakdown',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: RunDetailResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerGetRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getRunRoute, async (c) => {
    const { id } = c.req.valid('param');
    const run = await db.query.runs.findFirst({
      where: eq(runs.id, id),
      with: { project: true },
    });
    // Missing OR outside the caller's access → 404 (anti-enumeration).
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    if (!(await accessorAllowsProject(c, run.project))) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }

    const executions = await db.query.testExecutions.findMany({
      where: eq(testExecutions.runId, id),
      orderBy: [asc(testExecutions.startedAt)],
    });

    const { summary, files } = buildRunDetail(executions, run);
    return c.json({ run: serializeRun(run, run.project.name), summary, files }, 200);
  });
}
