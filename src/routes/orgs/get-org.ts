import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getOrgForMemberWithRole } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { OrgResponse, serializeOrg } from './schemas.js';

const getOrgRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}',
  operationId: 'getOrg',
  tags: ['orgs'],
  summary: 'Get an organization the current user belongs to',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OrgResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getOrgRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const { org, role } = await getOrgForMemberWithRole(orgId, c.get('user').id);
    return c.json(serializeOrg(org, role), 200);
  });
}
