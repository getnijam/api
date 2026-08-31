import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, gt, gte, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Db } from '../../db/client.js';
import { getDataDb } from '../../db/data-db.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import type { Run, TestExecution } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { findProjectForAccessor } from '../../services/read-access.js';
import { buildRunGroupRollup, type RunGroupRollup } from '../../services/run-group.js';
import type { AppEnv } from '../../lib/types.js';
import { RunListResponse, RunStatusFilter, UNSET_ENV, serializeRun } from './schemas.js';

const FAILED_STATUSES = ['failed', 'timedout', 'interrupted'] as const;

/**
 * SQL predicate for one concrete status value, the partition over (status, statFlaky):
 * passed = a clean pass, flaky = passed-with-retries, failed = any non-passing terminal.
 * A single value keeps this exact meaning (so API/MCP callers are unaffected); the web
 * app ORs `['passed','flaky']` to fold flaky-recovered runs into its Passed tab.
 */
function statusFilterSql(s: 'passed' | 'failed' | 'flaky'): SQL {
  if (s === 'passed') return and(eq(runs.status, 'passed'), eq(runs.statFlaky, 0))!;
  if (s === 'flaky') return and(eq(runs.status, 'passed'), gt(runs.statFlaky, 0))!;
  return inArray(runs.status, [...FAILED_STATUSES]);
}

const ListQuery = z.object({
  // A single value or an array; an array matches any of its members (OR). Hono maps a
  // repeated `?status=a&status=b` to an array and a lone `?status=a` to a string, so
  // both the web app (array) and single-value callers (MCP) validate against this union.
  status: z.union([RunStatusFilter, z.array(RunStatusFilter)]).optional().default('all'),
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

    // Run data lives in the project's org data DB (control today).
    const dataDb = await getDataDb(project.orgId);

    // Fold the (single | array) status into an OR over its concrete members; 'all' (or
    // an array containing it) means no status filter at all.
    const conditions: SQL[] = [eq(runs.projectId, projectId)];
    const requested = Array.isArray(status) ? status : [status];
    const concrete = requested.filter((s): s is 'passed' | 'failed' | 'flaky' => s !== 'all');
    if (concrete.length === 1) conditions.push(statusFilterSql(concrete[0]!));
    else if (concrete.length > 1) conditions.push(or(...concrete.map(statusFilterSql))!);
    if (branch) conditions.push(eq(runs.branch, branch));
    if (user) conditions.push(eq(runs.authorEmail, user));
    if (environment === UNSET_ENV) conditions.push(isNull(runs.environment));
    else if (environment) conditions.push(eq(runs.environment, environment));
    if (from) conditions.push(gte(runs.startedAt, new Date(from)));
    if (to) conditions.push(lte(runs.startedAt, new Date(to)));
    const where = and(...conditions);

    // Club re-run attempts: all runs sharing a ciRunId collapse into one group
    // (non-CI runs are their own group, keyed by id). Paginate over *groups*,
    // newest first, so a re-run never splits across pages.
    const gid = sql<string>`coalesce(${runs.ciRunId}, ${runs.id}::text)`;
    const repId = sql<string>`(array_agg(${runs.id} order by ${runs.ciRunAttempt} desc nulls last, ${runs.startedAt} desc))[1]`;
    const attemptCountExpr = sql<number>`count(*)::int`;

    const totalRes = await dataDb
      .select({ total: sql<number>`count(distinct coalesce(${runs.ciRunId}, ${runs.id}::text))::int` })
      .from(runs)
      .where(where);
    const total = totalRes[0]?.total ?? 0;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    // One row per group: its representative (latest attempt) + how many attempts.
    const groupRows = await dataDb
      .select({ gid, repId, attemptCount: attemptCountExpr })
      .from(runs)
      .where(where)
      .groupBy(gid)
      .orderBy(sql`max(${runs.startedAt}) desc`)
      .limit(pageSize)
      .offset((page - 1) * pageSize);

    const reps = groupRows.length
      ? await dataDb.query.runs.findMany({ where: inArray(runs.id, groupRows.map((g) => g.repId)) })
      : [];
    const repById = new Map(reps.map((r) => [r.id, r]));

    // Only multi-attempt groups (a re-run happened) need the cross-attempt rollup;
    // bounded to the current page, and gid === ciRunId for any multi-attempt group.
    const rollupByCiRunId = await computeRollups(
      dataDb,
      projectId,
      groupRows.filter((g) => g.attemptCount > 1).map((g) => g.gid),
    );

    const runsOut = groupRows.flatMap((g) => {
      const rep = repById.get(g.repId);
      if (!rep) return [];
      const rollup = g.attemptCount > 1 ? rollupByCiRunId.get(g.gid) : undefined;
      const summary = serializeRun(rep, project.name, {
        attemptCount: g.attemptCount,
        rolledUpStatus: rollup?.status ?? null,
      });
      // For a clubbed run, the representative is the latest attempt (which may have
      // run only a subset), so show the cross-attempt rolled-up counts instead.
      if (rollup) {
        summary.stats = {
          total: rollup.counts.total,
          passed: rollup.counts.passed,
          failed: rollup.counts.failed,
          skipped: rollup.counts.skipped,
          flaky: rollup.counts.flaky,
          // Approximation for the clubbed row: the representative (latest) attempt's
          // count, clamped so it can never exceed the cross-attempt failures and render
          // as "1 failed, 2 quarantined". An exact rollup would mean intersecting the
          // quarantine list with each group's rolled-up failures, a per-group query on a
          // paginated list endpoint. The run detail page reports the exact per-run count.
          quarantined: Math.min(rep.quarantinedFailed, rollup.counts.failed),
        };
      }
      return [summary];
    });

    return c.json({ runs: runsOut, total, page, pageSize, totalPages }, 200);
  });
}

/** Rolled-up status + counts per ciRunId, for the multi-attempt groups on the current page. */
async function computeRollups(
  dataDb: Db,
  projectId: string,
  ciRunIds: string[],
): Promise<Map<string, RunGroupRollup>> {
  const out = new Map<string, RunGroupRollup>();
  if (ciRunIds.length === 0) return out;

  const siblings = await dataDb.query.runs.findMany({
    where: and(eq(runs.projectId, projectId), inArray(runs.ciRunId, ciRunIds)),
  });
  const execs = siblings.length
    ? await dataDb.query.testExecutions.findMany({
        where: inArray(testExecutions.runId, siblings.map((r) => r.id)),
      })
    : [];

  const execsByRun = new Map<string, TestExecution[]>();
  for (const e of execs) {
    const list = execsByRun.get(e.runId) ?? execsByRun.set(e.runId, []).get(e.runId)!;
    list.push(e);
  }
  const byCiRunId = new Map<string, Run[]>();
  for (const r of siblings) {
    if (!r.ciRunId) continue;
    const list = byCiRunId.get(r.ciRunId) ?? byCiRunId.set(r.ciRunId, []).get(r.ciRunId)!;
    list.push(r);
  }
  for (const [ciRunId, groupRuns] of byCiRunId) {
    out.set(
      ciRunId,
      buildRunGroupRollup(groupRuns.map((run) => ({ run, executions: execsByRun.get(run.id) ?? [] }))),
    );
  }
  return out;
}
