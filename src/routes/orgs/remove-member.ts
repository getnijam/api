import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { removeMember } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './member-schemas.js';

const removeMemberRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/members/{userId}',
  operationId: 'removeOrgMember',
  tags: ['orgs'],
  summary: 'Remove a member from an organization',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid(), userId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Removed' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Cannot remove self' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerRemoveOrgMember(app: OpenAPIHono<AppEnv>): void {
  app.openapi(removeMemberRoute, async (c) => {
    const { orgId, userId } = c.req.valid('param');
    const requesterId = c.get('user').id;
    await assertOrgMember(requesterId, orgId); // 404 if requester isn't a member
    await removeMember(orgId, userId, requesterId);
    return c.json({ ok: true }, 200);
  });
}
