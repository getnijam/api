import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { createCheckoutUrl } from '../../services/polar.js';
import type { AppEnv } from '../../lib/types.js';
import { BillingRedirectResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/billing/checkout',
  operationId: 'createBillingCheckout',
  tags: ['orgs'],
  summary: 'Start a Pro checkout for an organization',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: BillingRedirectResponse } }, description: 'Hosted checkout URL' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Billing not configured' },
  },
});

export function registerCreateBillingCheckout(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const user = c.get('user');
    await assertOrgAdmin(user.id, orgId); // 404 if not a member, 403 if not admin
    const url = await createCheckoutUrl(orgId, user.email);
    c.get('log').info({ event: 'billing.checkout.started', orgId, userId: user.id }, 'billing checkout started');
    return c.json({ url }, 200);
  });
}
