import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { buildRunDetail } from '../../services/run-detail.js';
import { dispatchRunNotification } from '../../services/slack-dispatch.js';
import type { AppEnv } from '../../lib/types.js';
import { FinalizeRunBody, OkResponse } from './schemas.js';

const finalizeRunRoute = createRoute({
  method: 'patch',
  path: '/v1/runs/{id}',
  operationId: 'finalizeRun',
  tags: ['runs'],
  summary: 'Finalize a run (called by the reporter at the end of a run / shard)',
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: FinalizeRunBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerFinalizeRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(finalizeRunRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { finishedAt, shardIndex } = c.req.valid('json');
    const key = c.get('secretKey');

    const run = await db.query.runs.findFirst({ where: eq(runs.id, id), with: { project: true } });
    if (!run || !keyAllowsProject(key, run.project)) return c.json(apiError('RUN_NOT_FOUND'), 404);

    // Record this shard's completion (idempotent set-add). For a sharded run the
    // run completes only once every shard index has reported.
    let reported = run.shardsReported;
    if (run.shardTotal && shardIndex != null) {
      const [r] = await db
        .update(runs)
        .set({
          shardsReported: sql`(SELECT array_agg(DISTINCT e) FROM unnest(array_append(${runs.shardsReported}, ${shardIndex}::int)) AS e)`,
        })
        .where(eq(runs.id, id))
        .returning({ shardsReported: runs.shardsReported });
      reported = r?.shardsReported ?? reported;
    }
    const complete = !run.shardTotal || reported.length >= run.shardTotal;

    // Until the last shard reports, just record progress — the run stays 'running'.
    if (!complete) return c.json({ ok: true as const }, 200);

    // All shards in. Every shard persists its executions before it finalizes, so
    // by now the full set is present — derive run stats from it (sharding-safe;
    // reuses the same testStatus the UI uses). The reporter's own stats/status
    // payload is ignored (each shard only knows its own subset).
    const executions = await db.query.testExecutions.findMany({ where: eq(testExecutions.runId, id) });
    const { summary } = buildRunDetail(executions, run);

    // Atomically *claim* the finalization: only the request that flips the run
    // from not-finished → finished updates a row (the `isNull(finishedAt)` guard).
    // Concurrent or re-sent finalizes (e.g. racing shards, a network retry) match
    // zero rows, so the run is finalized — and notified — exactly once.
    const finalized = await db
      .update(runs)
      .set({
        status: summary.failed > 0 ? 'failed' : 'passed',
        finishedAt: new Date(finishedAt),
        statTotal: summary.total,
        // Flaky tests ultimately passed — fold them into statPassed (and surface
        // separately in statFlaky), matching the existing column convention used
        // by buildProjectRollup's pass-rate. buildRunDetail keeps them disjoint.
        statPassed: summary.passed + summary.flaky,
        statFailed: summary.failed,
        statSkipped: summary.skipped,
        statFlaky: summary.flaky,
        updatedAt: new Date(),
      })
      .where(and(eq(runs.id, id), isNull(runs.finishedAt)))
      .returning({ id: runs.id });

    // Fire a Slack notification only when THIS request actually finalized the run.
    // Not awaited, so it never adds latency to — or fails — the reporter's finalize
    // call; dispatchRunNotification is soft-fail by contract (never throws).
    if (finalized.length > 0) {
      void dispatchRunNotification({
        run,
        executions,
        summary,
        finishedAt: new Date(finishedAt),
      });
    }

    return c.json({ ok: true as const }, 200);
  });
}
