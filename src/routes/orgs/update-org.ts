import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateOrgBody, OrgResponse, serializeOrg, blankToNull } from './schemas.js';

const updateOrgRoute = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}',
  operationId: 'updateOrg',
  tags: ['orgs'],
  summary: "Update an organization's profile",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateOrgBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OrgResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerUpdateOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(updateOrgRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin

    const [org] = await db
      .update(orgs)
      .set({
        name: body.name.trim(),
        description: blankToNull(body.description),
        website: blankToNull(body.website),
        contactEmail: blankToNull(body.contactEmail),
        updatedAt: new Date(),
      })
      .where(eq(orgs.id, orgId))
      .returning();

    c.get('log').info({ event: 'org.updated', orgId, userId: c.get('user').id }, 'organization updated');
    return c.json(serializeOrg(org!, 'admin'), 200);
  });
}
