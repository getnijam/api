import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { findProjectForAccessor } from '../../services/read-access.js';
import { buildFlakyTests } from '../../services/test-explorer.js';
import type { AppEnv } from '../../lib/types.js';
import { FlakyTestsResponse } from './schemas.js';

// Flaky window: a test is flaky if it flaked in any of the last 10 finalized
// runs — recent enough to be actionable, bounded for the scan.
const RUN_WINDOW = 10;

const listFlakyRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/flaky-tests',
  operationId: 'listProjectFlakyTests',
  tags: ['projects'],
  summary: 'List tests that were flaky in the last 10 finalized runs',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: FlakyTestsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListProjectFlakyTests(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listFlakyRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const project = await findProjectForAccessor(c, projectId);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const recentRuns = await db.query.runs.findMany({
      where: and(eq(runs.projectId, projectId), isNotNull(runs.finishedAt)),
      orderBy: [desc(runs.startedAt)],
      limit: RUN_WINDOW,
      columns: { id: true, startedAt: true },
    });

    const execs = recentRuns.length
      ? await db.query.testExecutions.findMany({
          where: inArray(
            testExecutions.runId,
            recentRuns.map((r) => r.id),
          ),
        })
      : [];

    const tests = buildFlakyTests(recentRuns, execs);
    return c.json({ tests, runWindow: recentRuns.length }, 200);
  });
}
