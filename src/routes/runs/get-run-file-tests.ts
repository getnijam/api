import { createRoute, z } from '@hono/zod-openapi';
import { and, asc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForRun } from '../../db/data-db.js';
import { runs, testExecutions } from '../../db/schema/index.js';
import type { TestAttachment, TestExecution } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { listQuarantinedTestIds } from '../../services/quarantine.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { accessorAllowsProject } from '../../services/read-access.js';
import { testStatus } from '../../services/run-detail.js';
import { getArtifactStore } from '../../services/storage.js';
import type { ObjectStore } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { RunFileTestsResponse, type ArtifactSummary } from './schemas.js';

const getRunFileTestsRoute = createRoute({
  method: 'get',
  path: '/v1/runs/{runId}/tests',
  operationId: 'getRunFileTests',
  tags: ['runs'],
  summary: 'List the tests (with attempts + artifacts) for one spec file in a run',
  middleware: [requireReadAccess] as const,
  request: {
    params: z.object({ runId: z.string().uuid() }),
    query: z.object({ file: z.string().min(1) }),
  },
  responses: {
    200: { content: { 'application/json': { schema: RunFileTestsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

async function presignArtifact(
  store: ObjectStore,
  a: TestAttachment,
): Promise<z.infer<typeof ArtifactSummary>> {
  // Screenshots/videos render inline, so presign them upfront. A trace is opened
  // in the external viewer on click, so its URL is minted on demand (15 min) and
  // never prefetched, url stays null here.
  const url =
    a.kind === 'trace'
      ? null
      : await store.presignGet(a.objectKey, { contentType: a.contentType });
  return {
    id: a.id,
    kind: a.kind as z.infer<typeof ArtifactSummary>['kind'],
    contentType: a.contentType,
    sizeBytes: a.sizeBytes,
    name: a.name,
    url,
  };
}

export function registerGetRunFileTests(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getRunFileTestsRoute, async (c) => {
    const { runId } = c.req.valid('param');
    const { file } = c.req.valid('query');

    const orgId = await resolveOrgForRun(runId);
    if (!orgId) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const run = await dataDb.query.runs.findFirst({ where: eq(runs.id, runId), with: { project: true } });
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    if (!(await accessorAllowsProject(c, run.project))) {
      return c.json(apiError('RUN_NOT_FOUND'), 404);
    }
    const store = await getArtifactStore(run.project.orgId);

    const execs = await dataDb.query.testExecutions.findMany({
      where: and(eq(testExecutions.runId, runId), eq(testExecutions.file, file)),
      orderBy: [asc(testExecutions.startedAt)],
      with: { attachments: true },
    });

    // Group attempts by test (first-seen order), then resolve status + presign artifacts.
    const byTest = new Map<string, (TestExecution & { attachments: TestAttachment[] })[]>();
    for (const e of execs) {
      const list = byTest.get(e.testId);
      if (list) list.push(e);
      else byTest.set(e.testId, [e]);
    }

    const quarantined = await listQuarantinedTestIds(dataDb, run.projectId);
    const tests = await Promise.all(
      [...byTest.values()].map(async (group) => {
        const attemptsRows = [...group].sort((a, b) => a.retry - b.retry);
        const first = attemptsRows[0]!;
        const attempts = await Promise.all(
          attemptsRows.map(async (a) => ({
            id: a.id,
            retry: a.retry,
            status: a.status,
            durationMs: a.durationMs,
            errorMessage: a.errorMessage,
            shardIndex: a.shardIndex,
            startedAt: a.startedAt.toISOString(),
            artifacts: await Promise.all(a.attachments.map((att) => presignArtifact(store, att))),
          })),
        );
        return {
          testId: first.testId,
          title: first.title,
          titlePath: first.titlePath,
          status: testStatus(attemptsRows),
          quarantined: quarantined.has(first.testId),
          attempts,
        };
      }),
    );

    return c.json({ file, tests }, 200);
  });
}
