import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { previewInvite } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { InvitePreviewResponse, serializeInvitePreview } from './member-schemas.js';

// Public (no auth): the token is the capability. Lets the accept page show the
// org name + target email before the recipient signs in or signs up.
const previewInvitationRoute = createRoute({
  method: 'get',
  path: '/v1/invitations/{token}',
  operationId: 'previewInvitation',
  tags: ['orgs'],
  summary: 'Preview an invitation by its token',
  request: { params: z.object({ token: z.string().min(1) }) },
  responses: {
    200: { content: { 'application/json': { schema: InvitePreviewResponse } }, description: 'OK' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerPreviewInvitation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(previewInvitationRoute, async (c) => {
    const { token } = c.req.valid('param');
    const preview = await previewInvite(token);
    return c.json(serializeInvitePreview(preview), 200);
  });
}
