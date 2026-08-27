import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { removeMember } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './member-schemas.js';

const removeMemberRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/members/{userId}',
  operationId: 'removeOrgMember',
  tags: ['orgs'],
  summary: 'Remove a member from an organization',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid(), userId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Removed' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Cannot remove self / last admin' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerRemoveOrgMember(app: OpenAPIHono<AppEnv>): void {
  app.openapi(removeMemberRoute, async (c) => {
    const { orgId, userId } = c.req.valid('param');
    const requesterId = c.get('user').id;
    await assertOrgAdmin(requesterId, orgId); // 404 if not a member, 403 if not admin
    await removeMember(orgId, userId, requesterId);
    c.get('log').info({ event: 'org.member.removed', orgId, userId: requesterId, memberId: userId }, 'organization member removed');
    return c.json({ ok: true }, 200);
  });
}
