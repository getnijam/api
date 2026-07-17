import { createRoute } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { getDataDb } from '../../db/data-db.js';
import { projects, runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { completeRunFromExecutions } from '../../services/run-completion.js';
import type { AppEnv } from '../../lib/types.js';
import { CompleteRunBody, CompleteRunResponse } from './schemas.js';

const completeRunRoute = createRoute({
  method: 'post',
  path: '/v1/runs/complete',
  operationId: 'completeRun',
  tags: ['runs'],
  summary: 'Mark a sharded run complete (one post-matrix CI step, after all shards finish)',
  middleware: [requireIngestKey] as const,
  request: { body: { content: { 'application/json': { schema: CompleteRunBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: CompleteRunResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found / out of scope' },
  },
});

export function registerCompleteRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(completeRunRoute, async (c) => {
    const { projectId, ciRunId, ciRunAttempt } = c.req.valid('json');
    const key = c.get('secretKey');

    const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
    // Unknown project, or one this key isn't scoped to → same 404 (anti-enumeration).
    if (!project || !keyAllowsProject(key, project)) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const dataDb = await getDataDb(key.orgId);

    // Resolve the clubbed run by the same correlation key createRun builds.
    const groupKey = `${ciRunId}#${ciRunAttempt ?? '1'}`;
    const run = await dataDb.query.runs.findFirst({
      where: and(eq(runs.projectId, projectId), eq(runs.groupKey, groupKey)),
      with: { project: true },
    });
    // No run for that CI id (e.g. all shards failed to open one), benign no-op so
    // the CI completion step never fails the build.
    if (!run) return c.json({ ok: true as const, completed: false }, 200);

    const { completed } = await completeRunFromExecutions(run, new Date());
    c.get('log').info({ event: 'run.completed', runId: run.id, completed }, 'run completed');
    return c.json({ ok: true as const, completed }, 200);
  });
}
