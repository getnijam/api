import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, isNotNull, lt } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { getDataDb } from '../../db/data-db.js';
import { projects, runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { testStatus } from '../../services/run-detail.js';
import type { TestExecution } from '../../db/schema/index.js';
import type { AppEnv } from '../../lib/types.js';
import { FailedTestsResponse } from './schemas.js';

const FailedTestsQuery = z.object({
  /** The CI run id whose prior attempt's failures we want (e.g. GITHUB_RUN_ID). */
  ciRunId: z.string().min(1),
  /**
   * The *current* attempt; we return the failures of the highest attempt below it.
   * Omit to get the latest finalized attempt's failures.
   */
  attempt: z.coerce.number().int().optional(),
});

const getFailedTestsRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/failed-tests',
  operationId: 'getFailedTests',
  tags: ['runs'],
  summary: "Get the previous run's failed tests, so CI can re-run only those",
  // Ingest-key authed (the key CI already holds). This is the one read the ingest
  // key allows, and it returns only failed-test identifiers, never traces or data.
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({ projectId: z.string().uuid() }),
    query: FailedTestsQuery,
  },
  responses: {
    200: { content: { 'application/json': { schema: FailedTestsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerGetFailedTests(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getFailedTestsRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const { ciRunId, attempt } = c.req.valid('query');
    const key = c.get('secretKey');

    const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
    // Unknown project, or one this key isn't scoped to → same 404 (anti-enumeration),
    // matching createRun.
    if (!project || !keyAllowsProject(key, project)) {
      return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    }

    const dataDb = await getDataDb(key.orgId);

    // The prior attempt: the highest-numbered finalized run for this ciRunId that is
    // below the current attempt (or simply the latest finalized one when no attempt
    // is given). One row per attempt, since shards of an attempt club into one run.
    const prior = await dataDb.query.runs.findFirst({
      where: and(
        eq(runs.projectId, projectId),
        eq(runs.ciRunId, ciRunId),
        isNotNull(runs.finishedAt),
        attempt === undefined ? undefined : lt(runs.ciRunAttempt, attempt),
      ),
      orderBy: [desc(runs.ciRunAttempt), desc(runs.startedAt)],
    });

    if (!prior) {
      // No prior run (first attempt, or nothing finalized yet). CI runs the full
      // suite; never an error, so the build step is safe to always run.
      return c.json({ runId: null, ciRunId, attempt: null, tests: [] }, 200);
    }

    const executions = await dataDb.query.testExecutions.findMany({
      where: eq(testExecutions.runId, prior.id),
    });

    // Group attempts by stable test id; keep only tests whose final status is failed
    // (a test that flaked-then-passed within the prior run is not re-run).
    const byTest = new Map<string, TestExecution[]>();
    for (const e of executions) {
      const list = byTest.get(e.testId);
      if (list) list.push(e);
      else byTest.set(e.testId, [e]);
    }

    const tests = [];
    for (const attempts of byTest.values()) {
      if (testStatus(attempts) !== 'failed') continue;
      const rep = attempts[0]!; // file/title/line are identical across retries
      tests.push({
        testId: rep.testId,
        file: rep.file,
        line: rep.line,
        title: rep.title,
        titlePath: rep.titlePath,
        projectName: rep.projectName,
      });
    }

    c.get('log').info(
      {
        event: 'ingest.failed_tests.fetched',
        orgId: project.orgId,
        projectId,
        runId: prior.id,
        failed: tests.length,
      },
      'failed-tests fetched for re-run',
    );

    return c.json({ runId: prior.id, ciRunId, attempt: prior.ciRunAttempt, tests }, 200);
  });
}
