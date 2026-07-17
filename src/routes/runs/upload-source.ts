import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs, specSources } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import type { AppEnv } from '../../lib/types.js';
import { UploadSourceBody, OkResponse } from './schemas.js';

const uploadSourceRoute = createRoute({
  method: 'post',
  path: '/v1/runs/{id}/source',
  operationId: 'uploadRunSource',
  tags: ['runs'],
  summary: 'Store a spec file’s source for a run (opt-in; powers the test detail)',
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UploadSourceBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Stored' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run not found' },
  },
});

export function registerUploadRunSource(app: OpenAPIHono<AppEnv>): void {
  app.openapi(uploadSourceRoute, async (c) => {
    const { id: runId } = c.req.valid('param');
    const { file, content } = c.req.valid('json');
    const key = c.get('secretKey');

    const dataDb = await getDataDb(key.orgId);
    const run = await dataDb.query.runs.findFirst({ where: eq(runs.id, runId), with: { project: true } });
    if (!run || !keyAllowsProject(key, run.project)) return c.json(apiError('RUN_NOT_FOUND'), 404);

    await dataDb
      .insert(specSources)
      .values({ runId, file, content, sizeBytes: Buffer.byteLength(content, 'utf8') })
      .onConflictDoNothing({ target: [specSources.runId, specSources.file] });

    c.get('log').info({ event: 'ingest.source', runId }, 'spec source stored');
    return c.json({ ok: true as const }, 200);
  });
}
