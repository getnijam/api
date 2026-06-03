import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { getOrgIntegration } from '../../services/slack-config.js';
import { slackConfigured } from '../../services/slack.js';
import type { AppEnv } from '../../lib/types.js';
import { SlackStatusResponse, serializeSlackStatus } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/slack',
  operationId: 'getOrgSlackIntegration',
  tags: ['integrations'],
  summary: 'Slack connection status + config for an org',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: SlackStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetOrgSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const member = await assertOrgMember(c.get('user').id, orgId); // 404 for non-members
    const integration = await getOrgIntegration(orgId);
    return c.json(
      serializeSlackStatus(integration, slackConfigured(), member.role === 'admin'),
      200,
    );
  });
}
