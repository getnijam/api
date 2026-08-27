import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { acceptInvite } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { AcceptInviteResponse } from './member-schemas.js';

const acceptInvitationRoute = createRoute({
  method: 'post',
  path: '/v1/invitations/{token}/accept',
  operationId: 'acceptInvitation',
  tags: ['orgs'],
  summary: 'Accept an invitation as the signed-in user',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ token: z.string().min(1) }) },
  responses: {
    200: { content: { 'application/json': { schema: AcceptInviteResponse } }, description: 'Joined' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Expired' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Free plan seat limit reached' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Email mismatch' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerAcceptInvitation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(acceptInvitationRoute, async (c) => {
    const { token } = c.req.valid('param');
    const result = await acceptInvite(token, c.get('user'));
    c.get('log').info({ event: 'org.invitation.accepted', orgId: result.orgId, userId: c.get('user').id }, 'organization invitation accepted');
    return c.json(result, 200);
  });
}
