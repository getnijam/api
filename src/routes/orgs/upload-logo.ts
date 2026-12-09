import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { putObject, orgLogoKey } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { OrgResponse, serializeOrg } from './schemas.js';

const MAX_LOGO_BYTES = 2 * 1024 * 1024; // 2 MiB
const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const errResponse = { content: { 'application/json': { schema: ApiErrorSchema } } };

const uploadLogoRoute = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/logo',
  operationId: 'uploadOrgLogo',
  tags: ['orgs'],
  summary: 'Upload an organization logo (PNG/JPEG/WebP, max 2 MB)',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: {
      content: {
        'multipart/form-data': {
          // Optional on purpose: a request with no file reaches the handler, which answers
          // with its own "No file provided." message.
          schema: z.object({
            file: z.any().optional().openapi({ type: 'string', format: 'binary' }),
          }),
        },
      },
    },
  },
  responses: {
    200: { content: { 'application/json': { schema: OrgResponse } }, description: 'Stored' },
    400: { ...errResponse, description: 'No file' },
    401: { ...errResponse, description: 'Not authenticated' },
    403: { ...errResponse, description: 'Not an admin' },
    404: { ...errResponse, description: 'Not found' },
    413: { ...errResponse, description: 'Logo too large' },
    415: { ...errResponse, description: 'Unsupported image type' },
    502: { ...errResponse, description: 'Storage failure' },
  },
});

export function registerUploadOrgLogo(app: OpenAPIHono<AppEnv>): void {
  app.openapi(uploadLogoRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin

    const { file } = c.req.valid('form');
    if (!(file instanceof File)) {
      return c.json(apiError('VALIDATION_FAILED', { message: 'No file provided.' }), 400);
    }
    if (!ALLOWED_TYPES.has(file.type)) return c.json(apiError('LOGO_INVALID_TYPE'), 415);
    if (file.size > MAX_LOGO_BYTES) return c.json(apiError('LOGO_TOO_LARGE'), 413);

    const buf = Buffer.from(await file.arrayBuffer());
    const key = orgLogoKey(orgId);
    try {
      await putObject({ key, body: Readable.from(buf), contentType: file.type });
    } catch (err) {
      console.error('[nijam] org logo upload failed:', err);
      Sentry.captureException(err);
      return c.json(apiError('LOGO_UPLOAD_FAILED'), 502);
    }

    const [org] = await db
      .update(orgs)
      .set({
        logoObjectKey: key,
        logoContentType: file.type,
        logoUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(orgs.id, orgId))
      .returning();

    c.get('log').info({ event: 'org.logo.updated', orgId, userId: c.get('user').id }, 'organization logo updated');
    return c.json(serializeOrg(org!, 'admin'), 200);
  });
}
