import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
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
  summary: 'Finalize a non-sharded run (the reporter calls this at the end of a run)',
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
    const { finishedAt } = c.req.valid('json');
    const key = c.get('secretKey');

    const run = await db.query.runs.findFirst({ where: eq(runs.id, id), with: { project: true } });
    if (!run || !keyAllowsProject(key, run.project)) return c.json(apiError('RUN_NOT_FOUND'), 404);

    // Sharded runs are completed explicitly by a single post-matrix CI step
    // (POST /v1/runs/complete), never an individual shard — shards can't know when
    // the others finish. The current reporter already skips finalize when sharded;
    // this short-circuit also covers older reporters. Just record activity (for the
    // stale-run reaper) and ack, leaving the run open.
    if (run.shardTotal) {
      await db.update(runs).set({ updatedAt: new Date() }).where(eq(runs.id, id));
      return c.json({ ok: true as const }, 200);
    }

    // Non-sharded: finalize from the streamed executions (atomic, exactly-once notify).
    await completeRunFromExecutions(run, new Date(finishedAt));
    return c.json({ ok: true as const }, 200);
  });
}
