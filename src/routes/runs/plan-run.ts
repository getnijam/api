import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import type { AppEnv } from '../../lib/types.js';
import { PlanRunBody, OkResponse } from './schemas.js';

const planRunRoute = createRoute({
  method: 'post',
  path: '/v1/runs/{id}/plan',
  operationId: 'planRun',
  tags: ['runs'],
  summary: "Report a run's planned test total and spec files up front",
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: PlanRunBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerPlanRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(planRunRoute, async (c) => {
    const { id: runId } = c.req.valid('param');
    const { plannedTotal, plannedFiles } = c.req.valid('json');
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

    // Accumulate across shards: each --shard process plans only its own slice, so the
    // clubbed run's true total is the sum and its file list is the union. One /plan
    // call per shard (reporters never retry), so summing doesn't double-count.
    const files = new Set([...(run.plannedFiles ?? []), ...plannedFiles]);
    await dataDb
      .update(runs)
      .set({
        updatedAt: new Date(),
        plannedTotal: (run.plannedTotal ?? 0) + plannedTotal,
        plannedFiles: [...files],
      })
      .where(eq(runs.id, runId));

    return c.json({ ok: true as const }, 200);
  });
}
