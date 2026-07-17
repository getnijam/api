import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForAttachment } from '../../db/data-db.js';
import { testAttachments } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { accessorAllowsProject } from '../../services/read-access.js';
import { getArtifactStore } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { ArtifactUrlResponse } from './schemas.js';

const SIGNED_URL_TTL = 15 * 60; // 15 minutes

const getArtifactUrlRoute = createRoute({
  method: 'get',
  path: '/v1/attachments/{attachmentId}/url',
  operationId: 'getArtifactUrl',
  tags: ['runs'],
  summary: 'Mint a short-lived (15 min) presigned URL for an artifact, on demand',
  middleware: [requireReadAccess] as const,
  request: { params: z.object({ attachmentId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: ArtifactUrlResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetArtifactUrl(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getArtifactUrlRoute, async (c) => {
    const { attachmentId } = c.req.valid('param');

    // Flat artifact route: resolve the owning org (control) before opening the data DB.
    const orgId = await resolveOrgForAttachment(attachmentId);
    if (!orgId) return c.json(apiError('ARTIFACT_NOT_FOUND'), 404);
    const dataDb = await getDataDb(orgId);

    const attachment = await dataDb.query.testAttachments.findFirst({
      where: eq(testAttachments.id, attachmentId),
      with: { execution: { with: { run: { with: { project: true } } } } },
    });
    // Missing OR outside the caller's access → 404 (anti-enumeration).
    if (!attachment) return c.json(apiError('ARTIFACT_NOT_FOUND'), 404);
    if (!(await accessorAllowsProject(c, attachment.execution.run.project))) {
      return c.json(apiError('ARTIFACT_NOT_FOUND'), 404);
    }

    const store = await getArtifactStore(attachment.execution.run.project.orgId);
    const url = await store.presignGet(attachment.objectKey, {
      contentType: attachment.contentType,
      expiresIn: SIGNED_URL_TTL,
    });
    return c.json({ url }, 200);
  });
}
