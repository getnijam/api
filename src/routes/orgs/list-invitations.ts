import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { listInvites } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { InvitationListResponse, serializeInvitation } from './member-schemas.js';

const listInvitationsRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/invitations',
  operationId: 'listOrgInvitations',
  tags: ['orgs'],
  summary: 'List pending invitations for an organization',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: InvitationListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerListOrgInvitations(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listInvitationsRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member
    const invites = await listInvites(orgId);
    return c.json({ invitations: invites.map(serializeInvitation) }, 200);
  });
}
