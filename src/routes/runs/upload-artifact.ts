import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs, testExecutions, testAttachments } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { getArtifactStore, artifactKey } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { ArtifactKind, ArtifactUploadedResponse } from './schemas.js';

// Per-kind caps: traces + videos can be sizeable; screenshots are small.
const MAX_BYTES: Record<z.infer<typeof ArtifactKind>, number> = {
  trace: 100 * 1024 * 1024,
  video: 100 * 1024 * 1024,
  screenshot: 10 * 1024 * 1024,
};

const DEFAULT_CONTENT_TYPE: Record<z.infer<typeof ArtifactKind>, string> = {
  trace: 'application/zip',
  video: 'video/webm',
  screenshot: 'image/png',
};

const uploadArtifactRoute = createRoute({
  method: 'post',
  path: '/v1/runs/{id}/executions/{eid}/artifacts/{kind}',
  operationId: 'uploadArtifact',
  tags: ['runs'],
  summary: 'Stream a test artifact (trace/screenshot/video) for an execution to object storage',
  middleware: [requireIngestKey] as const,
  request: {
    params: z.object({
      id: z.string().uuid(),
      eid: z.string().uuid(),
      kind: ArtifactKind,
    }),
    // Body is a raw binary stream; read from c.req.raw.body (not JSON).
  },
  responses: {
    200: { content: { 'application/json': { schema: ArtifactUploadedResponse } }, description: 'Stored' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Empty body' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Run/execution not found' },
    413: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Artifact too large' },
    502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Storage failure' },
  },
});

export function registerUploadArtifact(app: OpenAPIHono<AppEnv>): void {
  app.openapi(uploadArtifactRoute, async (c) => {
    const { id: runId, eid, kind } = c.req.valid('param');
    const maxBytes = MAX_BYTES[kind];
    const secretKey = c.get('secretKey');
    const dataDb = await getDataDb(secretKey.orgId);

    // Cheap ownership + key-scope check before consuming the stream.
    const run = await dataDb.query.runs.findFirst({
      where: eq(runs.id, runId),
      with: { project: true },
    });
    if (!run || !keyAllowsProject(secretKey, run.project)) return c.json(apiError('RUN_NOT_FOUND'), 404);
    const execution = await dataDb.query.testExecutions.findFirst({
      where: and(eq(testExecutions.id, eid), eq(testExecutions.runId, runId)),
    });
    if (!execution) return c.json(apiError('EXECUTION_NOT_FOUND'), 404);

    const declaredLen = Number(c.req.header('content-length') ?? '');
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      return c.json(apiError('ARTIFACT_TOO_LARGE'), 413);
    }

    const webBody = c.req.raw.body;
    if (!webBody) return c.json(apiError('VALIDATION_FAILED', { message: 'Empty request body.' }), 400);

    // Count bytes as they flow and abort past the cap (memory stays O(1)).
    let total = 0;
    let tooLarge = false;
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          tooLarge = true;
          controller.error(new Error('ARTIFACT_TOO_LARGE'));
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const nodeStream = Readable.fromWeb(webBody.pipeThrough(counter) as never);

    const contentType = c.req.header('content-type') || DEFAULT_CONTENT_TYPE[kind];
    const attachmentId = randomUUID();
    const key = artifactKey(runId, eid, attachmentId);
    const store = await getArtifactStore(run.project.orgId);
    try {
      await store.putObject({ key, body: nodeStream, contentType });
    } catch (err) {
      if (tooLarge) return c.json(apiError('ARTIFACT_TOO_LARGE'), 413);
      console.error('[nijam] artifact upload failed:', err);
      Sentry.captureException(err);
      return c.json(apiError('ARTIFACT_UPLOAD_FAILED'), 502);
    }

    await dataDb.insert(testAttachments).values({
      id: attachmentId,
      executionId: eid,
      kind,
      objectKey: key,
      contentType,
      sizeBytes: total,
      name: kind,
    });

    c.get('log').info({ event: 'ingest.artifact', runId, executionId: eid, kind }, 'artifact stored');
    return c.json({ id: attachmentId, kind, sizeBytes: total }, 200);
  });
}
