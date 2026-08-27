import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { revokeInvite } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './member-schemas.js';

const revokeInvitationRoute = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/invitations/{invitationId}',
  operationId: 'revokeOrgInvitation',
  tags: ['orgs'],
  summary: 'Revoke a pending invitation',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid(), invitationId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Revoked' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerRevokeOrgInvitation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(revokeInvitationRoute, async (c) => {
    const { orgId, invitationId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin
    await revokeInvite(orgId, invitationId);
    c.get('log').info({ event: 'org.invitation.revoked', orgId, invitationId, userId: c.get('user').id }, 'organization invitation revoked');
    return c.json({ ok: true }, 200);
  });
}
