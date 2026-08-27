import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { createPortalUrl } from '../../services/polar.js';
import type { AppEnv } from '../../lib/types.js';
import { BillingRedirectResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/billing/portal',
  operationId: 'createBillingPortal',
  tags: ['orgs'],
  summary: 'Open the Polar customer portal for an organization',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: BillingRedirectResponse } }, description: 'Customer portal URL' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Billing not configured' },
  },
});

export function registerCreateBillingPortal(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin
    const url = await createPortalUrl(orgId);
    c.get('log').info({ event: 'billing.portal.opened', orgId, userId: c.get('user').id }, 'billing portal opened');
    return c.json({ url }, 200);
  });
}
