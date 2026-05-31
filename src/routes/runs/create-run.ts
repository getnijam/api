import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { projects, runs, secretKeys } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateRunBody, RunCreatedResponse } from './schemas.js';

const createRunRoute = createRoute({
  method: 'post',
  path: '/v1/runs',
  operationId: 'createRun',
  tags: ['runs'],
  summary: 'Open a test run (called by the reporter at the start of a run)',
  middleware: [requireIngestKey] as const,
  request: { body: { content: { 'application/json': { schema: CreateRunBody } } } },
  responses: {
    201: { content: { 'application/json': { schema: RunCreatedResponse } }, description: 'Created' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerCreateRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createRunRoute, async (c) => {
    const body = c.req.valid('json');
    const key = c.get('secretKey');

    const project = await db.query.projects.findFirst({ where: eq(projects.id, body.projectId) });
    // Unknown project, or a project this key isn't scoped to → same 404
    // (a key must not be able to probe which project UUIDs exist elsewhere).
    if (!project || !keyAllowsProject(key, project)) {
      return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    }

    // Record last-used at run start (once per run — cheap; avoids a write per execution/artifact).
    await db.update(secretKeys).set({ lastUsedAt: new Date() }).where(eq(secretKeys.id, key.id));

    const [run] = await db
      .insert(runs)
      .values({
        projectId: body.projectId,
        environment: body.environment,
        startedAt: new Date(body.startedAt),
        commitSha: body.commitSha,
        branch: body.branch,
        prNumber: body.prNumber,
        repository: body.repository,
        authorEmail: body.authorEmail,
        authorName: body.authorName,
        ciProvider: body.ciProvider,
        ciRunId: body.ciRunId,
        ciRunUrl: body.ciRunUrl,
      })
      .returning();

    return c.json({ id: run!.id }, 201);
  });
}
