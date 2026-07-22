import { createHash } from 'node:crypto';
import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { getDataDb } from '../../db/data-db.js';
import { orgs, runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { checkTestCap, recordUsage, billingEnforced } from '../../services/billing.js';
import { billingConfigured, ingestUsage } from '../../services/polar.js';
import { isByocActive } from '../../services/byoc.js';
import { creditUnitsFor, toCredits } from '../../lib/credits.js';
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
    402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Free plan test limit reached' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerCreateExecutions(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createExecutionsRoute, async (c) => {
    const { id: runId } = c.req.valid('param');
    const { executions, shardIndex } = c.req.valid('json');
    const key = c.get('secretKey');

    // Run/execution data lives in the org's data DB (control today); billing lookups
    // (orgs/usage) stay on the control db.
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
      // Plan enforcement: a Free org that's already at its monthly test limit
      // pauses ingestion (the batch that *crosses* the limit is allowed through,
      // so runs aren't half-stored; the next one is blocked). Pro is uncapped.
      if (billingEnforced()) {
        const cap = await checkTestCap(run.project.orgId);
        if (cap.over) return c.json(apiError('USAGE_LIMIT_REACHED'), 402);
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

      // Bill only newly-stored rows, so retried batches don't double-count. Credits
      // are framework-weighted: a Playwright test = 1 credit, a pytest/Vitest test =
      // 0.01 credit (tracked internally as centicredits via creditUnitsFor).
      const creditUnits = creditUnitsFor(run.project.testFramework, inserted.length);
      await recordUsage(run.project.orgId, { tests: inserted.length, creditUnits });

      // Pro orgs: meter usage to Polar (overage billed in arrears). Free orgs aren't Polar
      // customers, so skip. BYOC orgs keep their data in their own cloud, so metering is
      // waived, they pay the flat Pro base. Soft-fail inside `ingestUsage`. The deterministic
      // externalId (hash of the stored ids) lets Polar dedupe a retried push; a re-sent batch
      // stores 0 new rows here, so it never reaches this.
      if (inserted.length > 0 && billingConfigured()) {
        const org = await db.query.orgs.findFirst({
          where: eq(orgs.id, run.project.orgId),
          columns: { plan: true },
        });
        if (org?.plan === 'pro' && !(await isByocActive(run.project.orgId))) {
          const externalId = createHash('sha256')
            .update(inserted.map((r) => r.id).sort().join(','))
            .digest('hex');
          await ingestUsage(run.project.orgId, toCredits(creditUnits), externalId);
        }
      }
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
