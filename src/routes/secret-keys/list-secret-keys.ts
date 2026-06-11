import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq, or } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { secretKeys } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { SecretKeyListResponse, serializeSecretKey } from './schemas.js';

const listSecretKeysRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/secret-keys',
  operationId: 'listSecretKeys',
  tags: ['secret-keys'],
  summary: "List an organization's secret keys (masked) — ingest keys are org-wide, read keys are per-user",
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: SecretKeyListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
  },
});

export function registerListSecretKeys(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listSecretKeysRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const userId = c.get('user').id;
    await assertOrgMember(userId, orgId); // 404 if not a member

    const keys = await db.query.secretKeys.findMany({
      // Ingest keys are shared across the org (CI credentials, team-managed); read
      // keys are personal credentials — each user sees only the read (MCP) keys they
      // created, never another member's.
      where: and(
        eq(secretKeys.orgId, orgId),
        or(eq(secretKeys.kind, 'ingest'), eq(secretKeys.createdByUserId, userId)),
      ),
      orderBy: [desc(secretKeys.createdAt)],
      with: { project: true },
    });

    return c.json({ keys: keys.map((k) => serializeSecretKey(k, k.project)) }, 200);
  });
}
