import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { listMembers } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { MemberListResponse, serializeMember } from './member-schemas.js';

const listMembersRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/members',
  operationId: 'listOrgMembers',
  tags: ['orgs'],
  summary: 'List the members of an organization',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: MemberListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerListOrgMembers(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listMembersRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member
    const members = await listMembers(orgId);
    return c.json({ members: members.map(serializeMember) }, 200);
  });
}
