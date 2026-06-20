import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { listUserOrgMemberships } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { MyOrganizationsResponse } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/auth/me/organizations',
  operationId: 'listMyOrganizations',
  tags: ['auth'],
  summary: "List the organizations the current user belongs to (with leave-eligibility)",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: MyOrganizationsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerListMyOrganizations(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    return c.json({ organizations: await listUserOrgMemberships(c.get('user').id) }, 200);
  });
}
