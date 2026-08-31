import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runs, testExecutions } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { listQuarantinedTestIds, withQuarantine } from '../../services/quarantine.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import { buildProjectTests } from '../../services/test-explorer.js';
import type { AppEnv } from '../../lib/types.js';
import { TestExplorerResponse } from './schemas.js';

// Recent-run window: a test not seen in the last N finalized runs is treated as
// gone from the suite (keeps the scan bounded).
const RUN_WINDOW = 25;

const listTestsRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/tests',
  operationId: 'listProjectTests',
  tags: ['projects'],
  summary: 'List distinct test cases across the project with their current status',
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: TestExplorerResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListProjectTests(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listTestsRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const project = await findProjectForMember(projectId, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const dataDb = await getDataDb(project.orgId);
    const recentRuns = await dataDb.query.runs.findMany({
      where: and(eq(runs.projectId, projectId), isNotNull(runs.finishedAt)),
      orderBy: [desc(runs.startedAt)],
      limit: RUN_WINDOW,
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
    const tests = withQuarantine(buildProjectTests(recentRuns, execs), quarantined);
    const specFileCount = new Set(tests.map((t) => t.file)).size;
    return c.json({ tests, specFileCount }, 200);
  });
}
