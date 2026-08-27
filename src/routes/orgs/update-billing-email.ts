import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateBillingEmailBody, BillingEmailResponse, blankToNull } from './schemas.js';

const route = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}/billing/email',
  operationId: 'updateBillingEmail',
  tags: ['orgs'],
  summary: "Set the organization's Pro billing contact email",
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateBillingEmailBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: BillingEmailResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
  },
});

export function registerUpdateBillingEmail(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const { billingEmail } = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId); // 404 if not a member, 403 if not admin

    // Blank clears it; checkout then falls back to the acting admin's email. A live Pro org
    // keeps billing to its existing Polar customer regardless (we key that by orgId), so this
    // only changes the contact used on the NEXT checkout.
    const value = blankToNull(billingEmail);
    const [org] = await db
      .update(orgs)
      .set({ billingEmail: value, updatedAt: new Date() })
      .where(eq(orgs.id, orgId))
      .returning({ billingEmail: orgs.billingEmail });

    c.get('log').info(
      { event: 'billing.email.updated', orgId, userId: c.get('user').id },
      'billing email updated',
    );
    return c.json({ billingEmail: org!.billingEmail }, 200);
  });
}
