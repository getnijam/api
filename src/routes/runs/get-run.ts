import { createRoute, z } from '@hono/zod-openapi';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Db } from '../../db/client.js';
import { getDataDb, resolveOrgForRun } from '../../db/data-db.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import type { Run, TestExecution } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { accessorAllowsProject } from '../../services/read-access.js';
import { buildRunDetail } from '../../services/run-detail.js';
import { listQuarantinedTestIds } from '../../services/quarantine.js';
import { buildRunGroupRollup, compareAttempts } from '../../services/run-group.js';
import type { AppEnv } from '../../lib/types.js';
import { RunDetailResponse, serializeRun, serializeRunAttempt } from './schemas.js';

const getRunRoute = createRoute({
  method: 'get',
  path: '/v1/runs/{id}',
  operationId: 'getRun',
  tags: ['runs'],
  summary: 'Get a run with its per-spec-file breakdown',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: RunDetailResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerGetRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getRunRoute, async (c) => {
    const { id } = c.req.valid('param');
    // Flat run route: resolve the owning org (control) before touching run data,
    // so we open the right tenant DB under BYOC. Missing → 404 (anti-enumeration).
    const orgId = await resolveOrgForRun(id);
    if (!orgId) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const run = await dataDb.query.runs.findFirst({
      where: eq(runs.id, id),
      with: { project: true },
    });
    // Missing OR outside the caller's access → 404 (anti-enumeration).
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    if (!(await accessorAllowsProject(c, run.project))) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }

    const executions = await dataDb.query.testExecutions.findMany({
      where: eq(testExecutions.runId, id),
      orderBy: [asc(testExecutions.startedAt)],
    });

    // The project's quarantine list, so the file rows and the in-run filter can tell a
    // quarantined failure apart from a blocking one.
    const quarantined = await listQuarantinedTestIds(dataDb, run.projectId);
    const { summary, files } = buildRunDetail(executions, run, quarantined);

    // Clubbing: if this run is one attempt of a CI run that was re-run, attach the
    // sibling attempts + the cross-attempt rolled-up outcome.
    const group = await buildGroup(dataDb, run);
    const extra = group
      ? { attemptCount: group.attempts.length, rolledUpStatus: group.status }
      : undefined;

    return c.json({ run: serializeRun(run, run.project.name, extra), summary, files, group }, 200);
  });
}

type GroupBlock = z.infer<typeof RunDetailResponse>['group'];

/** Build the clubbed-attempts block, or null when this run stands alone. */
async function buildGroup(dataDb: Db, run: Run): Promise<GroupBlock> {
  if (!run.ciRunId) return null;

  const siblings = await dataDb.query.runs.findMany({
    where: and(eq(runs.projectId, run.projectId), eq(runs.ciRunId, run.ciRunId)),
  });
  if (siblings.length <= 1) return null; // no re-run, nothing to club

  const execs = await dataDb.query.testExecutions.findMany({
    where: inArray(testExecutions.runId, siblings.map((r) => r.id)),
  });
  const execsByRun = new Map<string, TestExecution[]>();
  for (const e of execs) {
    const list = execsByRun.get(e.runId) ?? execsByRun.set(e.runId, []).get(e.runId)!;
    list.push(e);
  }

  const rollup = buildRunGroupRollup(
    siblings.map((r) => ({ run: r, executions: execsByRun.get(r.id) ?? [] })),
  );
  const ordered = [...siblings].sort(compareAttempts); // oldest attempt first

  return {
    ciRunId: run.ciRunId,
    status: rollup.status,
    attempts: ordered.map(serializeRunAttempt),
    rolledUp: rollup.counts,
  };
}
