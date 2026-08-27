import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { leaveOrg } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { OkResponse } from './member-schemas.js';

const leaveOrgRoute = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/leave',
  operationId: 'leaveOrg',
  tags: ['orgs'],
  summary: 'Leave an organization (remove your own membership)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Left' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Sole admin cannot leave' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not a member' },
  },
});

export function registerLeaveOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(leaveOrgRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await leaveOrg(orgId, c.get('user').id);
    c.get('log').info({ event: 'org.member.left', orgId, userId: c.get('user').id }, 'organization member left');
    return c.json({ ok: true }, 200);
  });
}
