import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { changeMemberRole } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateMemberRoleBody, OkResponse } from './member-schemas.js';

const changeMemberRoleRoute = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}/members/{userId}',
  operationId: 'updateOrgMemberRole',
  tags: ['orgs'],
  summary: "Change a member's role (admin/member)",
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ orgId: z.string().uuid(), userId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateMemberRoleBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Updated' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Cannot demote the last admin' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerChangeOrgMemberRole(app: OpenAPIHono<AppEnv>): void {
  app.openapi(changeMemberRoleRoute, async (c) => {
    const { orgId, userId } = c.req.valid('param');
    const { role } = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin
    await changeMemberRole(orgId, userId, role);
    c.get('log').info({ event: 'org.member.role_changed', orgId, userId: c.get('user').id, memberId: userId, role }, 'organization member role changed');
    return c.json({ ok: true }, 200);
  });
}
