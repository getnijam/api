import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForRun } from '../../db/data-db.js';
import { runs, specSources } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { SourceResponse } from './schemas.js';

const getSourceRoute = createRoute({
  method: 'get',
  path: '/v1/runs/{runId}/source',
  operationId: 'getRunSource',
  tags: ['runs'],
  summary: 'Get a stored spec file’s source for a run',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ runId: z.string().uuid() }),
    query: z.object({ file: z.string().min(1) }),
  },
  responses: {
    200: { content: { 'application/json': { schema: SourceResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Source not found' },
  },
});

export function registerGetRunSource(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getSourceRoute, async (c) => {
    const { runId } = c.req.valid('param');
    const { file } = c.req.valid('query');

    // Flat run route: resolve the owning org (control) before touching run data.
    // Missing → 404 (anti-enumeration).
    const orgId = await resolveOrgForRun(runId);
    if (!orgId) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const run = await dataDb.query.runs.findFirst({ where: eq(runs.id, runId), with: { project: true } });
    if (!run) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, run.project.orgId);
    if (!member) return c.json(apiError('RUN_NOT_FOUND'), 404);

    const source = await dataDb.query.specSources.findFirst({
      where: and(eq(specSources.runId, runId), eq(specSources.file, file)),
    });
    if (!source) return c.json(apiError('SOURCE_NOT_FOUND'), 404);

    return c.json({ file: source.file, content: source.content }, 200);
  });
}
