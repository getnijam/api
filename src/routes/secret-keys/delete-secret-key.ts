import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, or } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { secretKeys } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './schemas.js';

const deleteSecretKeyRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/secret-keys/{keyId}',
  operationId: 'deleteSecretKey',
  tags: ['secret-keys'],
  summary: 'Revoke (delete) a secret key, read (MCP) keys can be revoked only by their creator',
  middleware: [requireAuth, blockImpersonation] as const,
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
    const userId = c.get('user').id;
    await assertOrgMember(userId, orgId); // 404 if not a member

    const deleted = await db
      .delete(secretKeys)
      .where(
        and(
          eq(secretKeys.id, keyId),
          eq(secretKeys.orgId, orgId),
          // Read (MCP) keys are personal: only their creator may revoke them. Ingest
          // keys are org-shared, so any member can. A mismatch matches no row → the
          // same 404 as a missing key (no leaking that another user's key exists).
          or(eq(secretKeys.kind, 'ingest'), eq(secretKeys.createdByUserId, userId)),
        ),
      )
      .returning({ id: secretKeys.id });
    if (deleted.length === 0) return c.json(apiError('SECRET_KEY_NOT_FOUND'), 404);

    c.get('log').info({ event: 'key.revoked', keyId, userId }, 'secret key revoked');
    return c.json({ ok: true as const }, 200);
  });
}
