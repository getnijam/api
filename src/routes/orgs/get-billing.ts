import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getOrgForMemberWithRole } from '../../services/org.js';
import { checkTestCap, seatUsage, billingEnforced } from '../../services/billing.js';
import { isByocActive } from '../../services/byoc.js';
import { planLimits, proChargeCents, PRO_BASE_CENTS } from '../../lib/plans.js';
import type { AppEnv } from '../../lib/types.js';
import { BillingResponse } from './schemas.js';

const getBillingRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/billing',
  operationId: 'getOrgBilling',
  tags: ['orgs'],
  summary: "Current plan, usage, and limits for an organization",
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: BillingResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
  },
});

export function registerGetOrgBilling(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getBillingRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const { org, role } = await getOrgForMemberWithRole(orgId, c.get('user').id); // 404 if not a member
    const limits = planLimits(org.plan);
    const cap = await checkTestCap(orgId);
    const seats = await seatUsage(orgId);
    // A Pro org with BYOC active is not metered: it keeps its data in its own cloud and
    // pays the flat Pro base. Surface that so the UI drops the metered credit indicator.
    const byoc = org.plan === 'pro' && (await isByocActive(orgId));

    // Amounts are admin-only (members see usage but never the charge). Pro is metered; a
    // BYOC (Pro) org pays the flat base; Free is $0.
    let estimateCents: number | null = null;
    if (role === 'admin') {
      if (byoc) estimateCents = PRO_BASE_CENTS;
      else if (org.plan === 'pro') estimateCents = proChargeCents(cap.used);
      else estimateCents = 0;
    }

    return c.json(
      {
        plan: org.plan,
        byoc,
        status: org.billingStatus,
        // Admin-only: the billing contact drives the settings field; members never see it.
        billingEmail: role === 'admin' ? org.billingEmail : null,
        retentionDays: Number.isFinite(limits.retentionDays) ? limits.retentionDays : null,
        usage: { credits: cap.used, tests: cap.tests, seats: seats.members },
        limits: {
          // BYOC waives metering, so it has no included-credit ceiling (null = unlimited).
          credits: byoc ? null : limits.creditsIncluded,
          seats: Number.isFinite(limits.seats) ? limits.seats : null,
        },
        estimateCents,
        resetsAt: cap.resetsAt.toISOString(),
        over: byoc ? false : cap.over,
        enforced: billingEnforced(),
      },
      200,
    );
  });
}
