import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { checkTestLimit, recordUsage } from '../../services/usage.js';
import { maxTestsPerMonth } from '../../lib/limits.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateExecutionsBody, OkResponse } from './schemas.js';

const createExecutionsRoute = createRoute({
  method: 'post',
  path: '/v1/runs/{id}/executions',
  operationId: 'createExecutions',
  tags: ['runs'],
  summary: 'Append a batch of test executions to a run',
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: CreateExecutionsBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Monthly test limit reached for this organization' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerCreateExecutions(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createExecutionsRoute, async (c) => {
    const { id: runId } = c.req.valid('param');
    const { executions, shardIndex } = c.req.valid('json');
    const key = c.get('secretKey');

    const dataDb = await getDataDb(key.orgId);
    const run = await dataDb.query.runs.findFirst({
      where: eq(runs.id, runId),
      with: { project: true },
    });
    // Missing run, or a run this key isn't scoped to → same 404 (anti-enumeration).
    if (!run || !keyAllowsProject(key, run.project)) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }

    let ingestedCount = 0;
    if (executions.length > 0) {
      // Instance limit (`MAX_TESTS_PER_MONTH`): an org already at its monthly limit stops
      // recording. The batch that *crosses* the limit is stored in full, so a run is never
      // cut mid-batch; the next one is refused. With no limit set nothing is checked.
      if (maxTestsPerMonth() !== null) {
        const usage = await checkTestLimit(run.project.orgId);
        if (usage.over) {
          // The reporters read `details` to say when reporting resumes.
          return c.json(
            apiError('USAGE_LIMIT_REACHED', {
              details: {
                limit: usage.limit,
                tests: usage.tests,
                resetsAt: usage.resetsAt.toISOString(),
              },
            }),
            402,
          );
        }
      }

      // Client-provided ids are the PK; onConflictDoNothing makes a retried
      // batch idempotent. (Rename-stitching across runs is computed read-side
      // later by grouping on test_id, falling back to file+title_path.)
      const inserted = await dataDb
        .insert(testExecutions)
        .values(
          executions.map((e) => ({
            id: e.id,
            runId,
            testId: e.testId,
            title: e.title,
            titlePath: e.titlePath,
            file: e.file,
            projectName: e.projectName,
            status: e.status,
            durationMs: e.durationMs,
            retry: e.retry,
            errorMessage: e.errorMessage,
            shardIndex: shardIndex ?? null,
            line: e.line ?? null,
            startedAt: new Date(e.startedAt),
          })),
        )
        .onConflictDoNothing()
        .returning({ id: testExecutions.id });
      ingestedCount = inserted.length;

      // Count only newly stored rows, so a retried batch is not counted twice. One stored
      // execution is one test, whatever the framework.
      await recordUsage(run.project.orgId, inserted.length);
    }

    // Record activity (keeps the run "fresh" so the stale-run reaper leaves it alone)
    // and recompute whether the run has a *confirmed* failure, so a still-running run
    // shows the red "Failing" badge instead of blue "Running". hadFailure is rolled
    // per test (a test's highest-retry attempt), not raw per attempt, and NOT sticky:
    // a test that fails an early attempt but passes on retry is flaky, not a failure,
    // so it must be able to clear the flag. Mirrors `testStatus`'s final-attempt rule.
    const attempts = await dataDb.query.testExecutions.findMany({
      where: eq(testExecutions.runId, runId),
      columns: { testId: true, retry: true, status: true },
    });
    const finalStatusByTest = new Map<string, { retry: number; status: string }>();
    for (const a of attempts) {
      const prev = finalStatusByTest.get(a.testId);
      if (!prev || a.retry > prev.retry) finalStatusByTest.set(a.testId, a);
    }
    const FAILING_STATUSES = new Set(['failed', 'timedOut', 'interrupted']);
    const hadFailure = [...finalStatusByTest.values()].some((t) => FAILING_STATUSES.has(t.status));
    await dataDb.update(runs).set({ updatedAt: new Date(), hadFailure }).where(eq(runs.id, runId));

    c.get('log').info({ event: 'ingest.executions', runId, count: ingestedCount }, 'executions ingested');
    return c.json({ ok: true as const }, 200);
  });
}
