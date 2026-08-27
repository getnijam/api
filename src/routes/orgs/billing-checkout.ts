import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { resolveBillingEmail, subAddressEmail } from '../../services/billing.js';
import { createCheckoutUrl, isDuplicateEmailError } from '../../services/polar.js';
import type { AppEnv } from '../../lib/types.js';
import { BillingRedirectResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/billing/checkout',
  operationId: 'createBillingCheckout',
  tags: ['orgs'],
  summary: 'Start a Pro checkout for an organization',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: BillingRedirectResponse } }, description: 'Hosted checkout URL' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Billing email already in use' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Billing not configured' },
  },
});

export function registerCreateBillingCheckout(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const user = c.get('user');
    await assertOrgAdmin(user.id, orgId); // 404 if not a member, 403 if not admin

    // Pick a Polar customer email that is unique across this user's orgs (Polar allows one
    // customer per email). resolveBillingEmail sub-addresses only on a real clash.
    const org = await db.query.orgs.findFirst({
      where: eq(orgs.id, orgId),
      columns: { billingEmail: true },
    });
    let email = await resolveBillingEmail(orgId, org?.billingEmail ?? null, user.email);

    let url: string;
    try {
      url = await createCheckoutUrl(orgId, email);
    } catch (err) {
      // Narrow race: a sibling org claimed the same email before its customer id was
      // mirrored back, so the pre-check missed it. Retry once with a sub-address; any
      // other failure (or a still-colliding sub-address) surfaces as usual.
      if (!isDuplicateEmailError(err)) throw err;
      const retry = subAddressEmail(email, orgId);
      if (retry === email) throw new HttpError(409, 'BILLING_EMAIL_TAKEN');
      email = retry;
      try {
        url = await createCheckoutUrl(orgId, email);
      } catch (retryErr) {
        if (isDuplicateEmailError(retryErr)) throw new HttpError(409, 'BILLING_EMAIL_TAKEN');
        throw retryErr;
      }
    }

    // Persist the resolved contact so it is stable, shown in billing settings, and visible
    // to a sibling org's checkout as a claim on this address.
    await db.update(orgs).set({ billingEmail: email, updatedAt: new Date() }).where(eq(orgs.id, orgId));

    c.get('log').info({ event: 'billing.checkout.started', orgId, userId: user.id }, 'billing checkout started');
    return c.json({ url }, 200);
  });
}
