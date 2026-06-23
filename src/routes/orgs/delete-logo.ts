import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { deleteObject } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { OrgResponse, serializeOrg } from './schemas.js';

const deleteLogoRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/logo',
  operationId: 'deleteOrgLogo',
  tags: ['orgs'],
  summary: "Remove an organization's logo",
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OrgResponse } }, description: 'Removed' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerDeleteOrgLogo(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteLogoRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin

    const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
    if (org?.logoObjectKey) {
      try {
        await deleteObject(org.logoObjectKey);
      } catch (err) {
        // Best-effort: clear the row even if R2 delete fails (object becomes orphaned).
        console.error('[nijam] org logo delete failed:', err);
        Sentry.captureException(err);
      }
    }

    const [updated] = await db
      .update(orgs)
      .set({ logoObjectKey: null, logoContentType: null, logoUpdatedAt: null, updatedAt: new Date() })
      .where(eq(orgs.id, orgId))
      .returning();

    c.get('log').info({ event: 'org.logo.removed', orgId, userId: c.get('user').id }, 'organization logo removed');
    return c.json(serializeOrg(updated!, 'admin'), 200);
  });
}
