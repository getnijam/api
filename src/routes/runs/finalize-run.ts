import { createRoute, z } from '@hono/zod-openapi';
import { eq, sql } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { completeRunFromExecutions } from '../../services/run-completion.js';
import type { AppEnv } from '../../lib/types.js';
import { FinalizeRunBody, OkResponse } from './schemas.js';

const finalizeRunRoute = createRoute({
  method: 'patch',
  path: '/v1/runs/{id}',
  operationId: 'finalizeRun',
  tags: ['runs'],
  summary: 'Finalize a run or shard (the reporter calls this when a run / shard ends)',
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

    const dataDb = await getDataDb(key.orgId);
    const run = await dataDb.query.runs.findFirst({ where: eq(runs.id, id), with: { project: true } });
    if (!run || !keyAllowsProject(key, run.project)) return c.json(apiError('RUN_NOT_FOUND'), 404);

    // Sharded run (`--shard=i/N`): each shard finalizes independently, so record this
    // shard's index (idempotent set-add) and complete the clubbed run only once every
    // shard has reported, Playwright tells us the total, so no extra step is needed.
    // The set-add returns the post-update set (fresh count, race-safe) and bumps
    // updatedAt, keeping the run "fresh" for the stale-run reaper while shards finish.
    if (run.shardTotal) {
      let reported = run.shardsReported;
      if (shardIndex != null) {
        const [updated] = await dataDb
          .update(runs)
          .set({
            shardsReported: sql`(SELECT array_agg(DISTINCT e) FROM unnest(array_append(${runs.shardsReported}, ${shardIndex}::int)) AS e)`,
            updatedAt: new Date(),
          })
          .where(eq(runs.id, id))
          .returning({ shardsReported: runs.shardsReported });
        reported = updated?.shardsReported ?? reported;
      }
      if (reported.length < run.shardTotal) return c.json({ ok: true as const }, 200); // wait for the rest
    }

    // All shards in (or a non-sharded run): finalize from the streamed executions
    // (atomic claim → terminal status + exactly-once Slack notification).
    const { completed } = await completeRunFromExecutions(run, new Date(finishedAt));
    c.get('log').info({ event: 'run.finalized', runId: run.id, completed }, 'run finalized');
    return c.json({ ok: true as const }, 200);
  });
}
