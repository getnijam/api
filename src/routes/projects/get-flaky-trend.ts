import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, gte, isNotNull, sql } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runs } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { FlakyTrendResponse } from './schemas.js';

// Trend window: flaky-test counts per calendar day over the last 30 days.
const TREND_DAYS = 30;

const flakyTrendRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/flaky-trend',
  operationId: 'getProjectFlakyTrend',
  tags: ['projects'],
  summary: 'Flaky-test counts grouped by day over the last 30 days',
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: FlakyTrendResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerGetProjectFlakyTrend(app: OpenAPIHono<AppEnv>): void {
  app.openapi(flakyTrendRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const project = await findProjectForMember(projectId, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Group by the server-side createdAt (UTC, now()-based) so day labels don't
    // shift with the reporter's timezone. statFlaky is already rolled up per run.
    const since = new Date(Date.now() - TREND_DAYS * 24 * 60 * 60 * 1000);
    const day = sql<string>`to_char(${runs.createdAt}, 'YYYY-MM-DD')`;

    const dataDb = await getDataDb(project.orgId);
    const rows = await dataDb
      .select({ date: day, count: sql<number>`coalesce(sum(${runs.statFlaky}), 0)::int` })
      .from(runs)
      .where(
        and(eq(runs.projectId, projectId), isNotNull(runs.finishedAt), gte(runs.createdAt, since)),
      )
      .groupBy(day)
      .orderBy(day);

    // Only days that actually had flaky tests; the client decides whether there
    // are enough flaky tests overall to plot.
    const points = rows.filter((r) => r.count > 0).map((r) => ({ date: r.date, count: r.count }));
    return c.json({ points }, 200);
  });
}
