import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { secretKeys } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './schemas.js';

const deleteSecretKeyRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/secret-keys/{keyId}',
  operationId: 'deleteSecretKey',
  tags: ['secret-keys'],
  summary: 'Revoke (delete) an ingest secret key — CI using it can no longer upload',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid(), keyId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Revoked' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerDeleteSecretKey(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteSecretKeyRoute, async (c) => {
    const { orgId, keyId } = c.req.valid('param');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member

    const deleted = await db
      .delete(secretKeys)
      .where(and(eq(secretKeys.id, keyId), eq(secretKeys.orgId, orgId)))
      .returning({ id: secretKeys.id });
    if (deleted.length === 0) return c.json(apiError('SECRET_KEY_NOT_FOUND'), 404);

    return c.json({ ok: true as const }, 200);
  });
}
