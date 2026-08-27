import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin, countOrgProjects } from '../../services/org.js';
import { deleteObject } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './member-schemas.js';

const deleteOrgRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}',
  operationId: 'deleteOrg',
  tags: ['orgs'],
  summary: 'Delete an organization (admin only; must have no projects)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Deleted' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization still has projects' },
    502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Stored files could not be removed' },
  },
});

export function registerDeleteOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteOrgRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin

    // An org with projects can't be deleted, the user must delete those first
    // (so we never bulk-purge run data behind a single org-delete click).
    if ((await countOrgProjects(orgId)) > 0) throw new HttpError(409, 'ORG_HAS_PROJECTS');

    const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
    if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');

    // Remove the org logo from R2 first; abort if it fails (no orphaned object).
    if (org.logoObjectKey) {
      try {
        await deleteObject(org.logoObjectKey);
      } catch (err) {
        console.error('[nijam] org logo R2 cleanup failed:', err);
        Sentry.captureException(err);
        throw new HttpError(502, 'ASSET_DELETE_FAILED');
      }
    }

    // org_members, org_invitations, org_usage_periods cascade via their FKs.
    await db.delete(orgs).where(eq(orgs.id, orgId));
    c.get('log').info({ event: 'org.deleted', orgId, userId: c.get('user').id }, 'organization deleted');
    return c.json({ ok: true }, 200);
  });
}
