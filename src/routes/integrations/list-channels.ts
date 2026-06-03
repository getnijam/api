import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgIntegration, decryptBotToken } from '../../services/slack-config.js';
import { listChannels } from '../../services/slack.js';
import type { AppEnv } from '../../lib/types.js';
import { SlackChannelsResponse } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/slack/channels',
  operationId: 'listOrgSlackChannels',
  tags: ['integrations'],
  summary: 'List Slack channels the bot can post to (for the channel picker)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: SlackChannelsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slack not connected' },
  },
});

export function registerListOrgSlackChannels(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);
    const integration = await getOrgIntegration(orgId);
    if (!integration) throw new HttpError(409, 'SLACK_NOT_CONNECTED');
    const channels = await listChannels(decryptBotToken(integration));
    return c.json({ channels }, 200);
  });
}
