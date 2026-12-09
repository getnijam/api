import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { canCreateOrg, listUserOrgs } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { OrgListResponse, serializeOrgSummary } from './schemas.js';

const listOrgsRoute = createRoute({
  method: 'get',
  path: '/v1/orgs',
  operationId: 'listOrgs',
  tags: ['orgs'],
  summary: 'List organizations the current user belongs to',
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: OrgListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerListOrgs(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listOrgsRoute, async (c) => {
    const userId = c.get('user').id;
    const [rows, canCreate] = await Promise.all([listUserOrgs(userId), canCreateOrg(userId)]);
    return c.json({ orgs: rows.map((r) => serializeOrgSummary(r.org, r.role)), canCreate }, 200);
  });
}
