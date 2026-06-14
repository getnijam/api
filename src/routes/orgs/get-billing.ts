import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getOrgForMemberWithRole } from '../../services/org.js';
import { checkTestCap, seatUsage, billingEnforced } from '../../services/billing.js';
import { planLimits, proChargeCents } from '../../lib/plans.js';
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

    return c.json(
      {
        plan: org.plan,
        status: org.billingStatus,
        retentionDays: limits.retentionDays,
        usage: { credits: cap.used, tests: cap.tests, seats: seats.members },
        limits: {
          credits: limits.creditsIncluded,
          seats: Number.isFinite(limits.seats) ? limits.seats : null,
        },
        // Amounts are admin-only — members see usage but never the charge.
        estimateCents: role === 'admin' ? (org.plan === 'pro' ? proChargeCents(cap.used) : 0) : null,
        resetsAt: cap.resetsAt.toISOString(),
        over: cap.over,
        enforced: billingEnforced(),
      },
      200,
    );
  });
}
