import { createRoute, z } from '@hono/zod-openapi';
import { and, count, desc, eq, gt, gte, inArray, isNull, lte, type SQL } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { findProjectForAccessor } from '../../services/read-access.js';
import type { AppEnv } from '../../lib/types.js';
import { RunListResponse, RunStatusFilter, UNSET_ENV, serializeRun } from './schemas.js';

const FAILED_STATUSES = ['failed', 'timedout', 'interrupted'] as const;

const ListQuery = z.object({
  status: RunStatusFilter.optional().default('all'),
  branch: z.string().optional(),
  user: z.string().optional(),
  /** Exact environment tag, or the `(unset)` sentinel for runs with none. */
  environment: z.string().optional(),
  /** Inclusive run-date range (ISO-8601 datetimes); filters on `startedAt`. */
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const listProjectRunsRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/runs',
  operationId: 'listProjectRuns',
  tags: ['runs'],
  summary: 'List runs for a project (filtered + paginated)',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ projectId: z.string().uuid() }), query: ListQuery },
  responses: {
    200: { content: { 'application/json': { schema: RunListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListRuns(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listProjectRunsRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const { status, branch, user, environment, from, to, page, pageSize } = c.req.valid('query');

    // Access via org membership or secret-key scope; forbidden == missing.
    const project = await findProjectForAccessor(c, projectId);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Status is a partition: passed = clean pass, flaky = passed-with-retries,
    // failed = any non-passing terminal status.
    const conditions: SQL[] = [eq(runs.projectId, projectId)];
    if (status === 'passed') conditions.push(eq(runs.status, 'passed'), eq(runs.statFlaky, 0));
    else if (status === 'flaky') conditions.push(eq(runs.status, 'passed'), gt(runs.statFlaky, 0));
    else if (status === 'failed') conditions.push(inArray(runs.status, [...FAILED_STATUSES]));
    if (branch) conditions.push(eq(runs.branch, branch));
    if (user) conditions.push(eq(runs.authorEmail, user));
    if (environment === UNSET_ENV) conditions.push(isNull(runs.environment));
    else if (environment) conditions.push(eq(runs.environment, environment));
    if (from) conditions.push(gte(runs.startedAt, new Date(from)));
    if (to) conditions.push(lte(runs.startedAt, new Date(to)));
    const where = and(...conditions);

    const totalRows = await db.select({ total: count() }).from(runs).where(where);
    const total = totalRows[0]?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    const rows = await db.query.runs.findMany({
      where,
      orderBy: [desc(runs.startedAt)],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });

    return c.json(
      {
        runs: rows.map((r) => serializeRun(r, project.name)),
        total,
        page,
        pageSize,
        totalPages,
      },
      200,
    );
  });
}
