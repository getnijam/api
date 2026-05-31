import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import { FinalizeRunBody, OkResponse } from './schemas.js';

const finalizeRunRoute = createRoute({
  method: 'patch',
  path: '/v1/runs/{id}',
  operationId: 'finalizeRun',
  tags: ['runs'],
  summary: 'Finalize a run with its status and summary stats',
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: FinalizeRunBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'OK' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerFinalizeRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(finalizeRunRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { status, finishedAt, stats } = c.req.valid('json');

    const [updated] = await db
      .update(runs)
      .set({
        status,
        finishedAt: new Date(finishedAt),
        statTotal: stats.total,
        statPassed: stats.passed,
        statFailed: stats.failed,
        statSkipped: stats.skipped,
        statFlaky: stats.flaky,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, id))
      .returning();

    if (!updated) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }
    return c.json({ ok: true as const }, 200);
  });
}
