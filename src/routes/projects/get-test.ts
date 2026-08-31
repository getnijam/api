import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runs, testExecutions, specSources } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { findProjectForAccessor } from '../../services/read-access.js';
import { buildTestDetail } from '../../services/test-explorer.js';
import { listQuarantinedTestIds } from '../../services/quarantine.js';
import type { AppEnv } from '../../lib/types.js';
import { TestDetailResponse } from './schemas.js';

const RUN_WINDOW = 30;

const getTestRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/tests/{testId}',
  operationId: 'getProjectTest',
  tags: ['projects'],
  summary: 'Get one test case with its run history and latest source version',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ projectId: z.string().uuid(), testId: z.string().min(1) }) },
  responses: {
    200: { content: { 'application/json': { schema: TestDetailResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetProjectTest(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getTestRoute, async (c) => {
    const { projectId, testId } = c.req.valid('param');
    const project = await findProjectForAccessor(c, projectId);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const dataDb = await getDataDb(project.orgId);
    const recentRuns = await dataDb.query.runs.findMany({
      where: and(eq(runs.projectId, projectId), isNotNull(runs.finishedAt)),
      orderBy: [desc(runs.startedAt)], // newest first
      limit: RUN_WINDOW,
      columns: {
        id: true,
        startedAt: true,
        commitSha: true,
        branch: true,
        repository: true,
        ciProvider: true,
        ciRunUrl: true,
      },
    });
    const runIds = recentRuns.map((r) => r.id);

    const execs = runIds.length
      ? await dataDb.query.testExecutions.findMany({
          where: and(inArray(testExecutions.runId, runIds), eq(testExecutions.testId, testId)),
        })
      : [];

    const detail = buildTestDetail(recentRuns, execs);
    if (!detail) return c.json(apiError('TEST_NOT_FOUND'), 404);

    // Source = the latest version we have: the most recent window run that uploaded
    // this file (recentRuns is newest-first, so the first match wins). Pin the
    // highlighted line to that run's version of the test.
    const srcRows = await dataDb.query.specSources.findMany({
      where: and(inArray(specSources.runId, runIds), eq(specSources.file, detail.test.file)),
      columns: { runId: true },
    });
    const srcRunIds = new Set(srcRows.map((s) => s.runId));
    const sourceRun = recentRuns.find((r) => srcRunIds.has(r.id)) ?? null;

    const source = sourceRun
      ? {
          id: sourceRun.id,
          commitSha: sourceRun.commitSha,
          branch: sourceRun.branch,
          repository: sourceRun.repository,
          ciProvider: sourceRun.ciProvider,
          ciRunUrl: sourceRun.ciRunUrl,
          line: detail.lineByRun.get(sourceRun.id) ?? detail.test.line,
        }
      : null;

    const quarantined = await listQuarantinedTestIds(dataDb, projectId);
    return c.json(
      {
        test: { ...detail.test, quarantined: quarantined.has(detail.test.testId) },
        history: detail.history,
        latestRun: detail.latestRun,
        source,
      },
      200,
    );
  });
}
