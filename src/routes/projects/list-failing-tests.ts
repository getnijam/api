import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, gte, inArray, isNotNull, lte, type SQL } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runs, testExecutions } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { listQuarantinedTestIds, withQuarantine } from '../../services/quarantine.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { findProjectForAccessor } from '../../services/read-access.js';
import { buildFailingTests } from '../../services/test-explorer.js';
import type { AppEnv } from '../../lib/types.js';
import { FailingTestsResponse, TestDateRangeQuery } from './schemas.js';

// Failing window: a test is listed if it failed in any finalized run from the
// last 2 weeks (overridable via the from/to date range). MAX_RUNS bounds the scan
// for very active projects.
const WINDOW_DAYS = 14;
const MAX_RUNS = 200;

const listFailingRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/failing-tests',
  operationId: 'listProjectFailingTests',
  tags: ['projects'],
  summary: 'List tests that failed in the last 2 weeks (or a given date range)',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ projectId: z.string().uuid() }), query: TestDateRangeQuery },
  responses: {
    200: { content: { 'application/json': { schema: FailingTestsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListProjectFailingTests(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listFailingRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const { from, to } = c.req.valid('query');
    const project = await findProjectForAccessor(c, projectId);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Default to the last 2 weeks; an explicit `from` overrides the floor.
    const fromDate = from
      ? new Date(from)
      : new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
    const conditions: SQL[] = [
      eq(runs.projectId, projectId),
      isNotNull(runs.finishedAt),
      gte(runs.startedAt, fromDate),
    ];
    if (to) conditions.push(lte(runs.startedAt, new Date(to)));

    const dataDb = await getDataDb(project.orgId);
    const recentRuns = await dataDb.query.runs.findMany({
      where: and(...conditions),
      orderBy: [desc(runs.startedAt)],
      limit: MAX_RUNS,
      columns: { id: true, startedAt: true },
    });

    const execs = recentRuns.length
      ? await dataDb.query.testExecutions.findMany({
          where: inArray(
            testExecutions.runId,
            recentRuns.map((r) => r.id),
          ),
        })
      : [];

    const quarantined = await listQuarantinedTestIds(dataDb, projectId);
    const tests = withQuarantine(buildFailingTests(recentRuns, execs), quarantined);
    return c.json({ tests, runWindow: recentRuns.length }, 200);
  });
}
