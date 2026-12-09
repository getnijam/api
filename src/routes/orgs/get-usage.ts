import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { checkTestLimit, memberCounts } from '../../services/usage.js';
import type { AppEnv } from '../../lib/types.js';
import { UsageResponse } from './schemas.js';

const getUsageRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/usage',
  operationId: 'getOrgUsage',
  tags: ['orgs'],
  summary: "This cycle's test usage and the instance limit for an organization",
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: UsageResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Organization not found' },
  },
});

export function registerGetOrgUsage(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getUsageRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member
    const usage = await checkTestLimit(orgId);
    const { members, pendingInvites } = await memberCounts(orgId);
    return c.json(
      {
        tests: usage.tests,
        limit: usage.limit,
        over: usage.over,
        periodStart: usage.periodStart.toISOString(),
        resetsAt: usage.resetsAt.toISOString(),
        members,
        pendingInvites,
      },
      200,
    );
  });
}
