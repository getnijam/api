import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { inviteToOrg } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateInviteBody, InvitationSummary, serializeInvitation } from './member-schemas.js';

const createInvitationRoute = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/invitations',
  operationId: 'createOrgInvitation',
  tags: ['orgs'],
  summary: 'Invite someone to an organization by email',
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: CreateInviteBody } } },
  },
  responses: {
    201: { content: { 'application/json': { schema: InvitationSummary } }, description: 'Invitation sent' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Free plan seat limit reached' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Already a member' },
  },
});

export function registerCreateOrgInvitation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createInvitationRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const { email, role } = c.req.valid('json');
    const userId = c.get('user').id;
    await assertOrgAdmin(userId, orgId); // 404 if not a member, 403 if not admin
    const invite = await inviteToOrg(orgId, email, userId, role);
    c.get('log').info({ event: 'org.invitation.created', orgId, role, userId }, 'organization invitation created');
    return c.json(serializeInvitation(invite), 201);
  });
}
