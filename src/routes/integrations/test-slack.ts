import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgIntegration, decryptBotToken } from '../../services/slack-config.js';
import { postMessage } from '../../services/slack.js';
import type { AppEnv } from '../../lib/types.js';
import { SlackOkResponse, webUrl } from './schemas.js';

const TestBody = z
  .object({ channelId: z.string().min(1).max(64).optional() })
  .openapi('SlackTestBody');

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/integrations/slack/test',
  operationId: 'testOrgSlack',
  tags: ['integrations'],
  summary: 'Send a test message to confirm Slack wiring',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: TestBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: SlackOkResponse } }, description: 'Sent' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not connected / no channel' },
    502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slack rejected the message' },
  },
});

export function registerTestOrgSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const { channelId } = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId);

    const integration = await getOrgIntegration(orgId);
    if (!integration) throw new HttpError(409, 'SLACK_NOT_CONNECTED');
    const channel = channelId ?? integration.defaultChannelId;
    if (!channel) throw new HttpError(409, 'SLACK_NOT_CONNECTED');

    await postMessage(decryptBotToken(integration), channel, {
      text: '✅ Nijam is connected to this channel — test runs will post here.',
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: '✅ *Nijam is connected to this channel.*\nWhen your Playwright runs finish, their results will post here.',
          },
        },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              text: { type: 'plain_text', text: 'Open Nijam', emoji: true },
              url: `${webUrl()}/orgs/${orgId}/integrations/slack`,
            },
          ],
        },
      ],
    });

    c.get('log').info(
      { event: 'integration.slack.test_sent', orgId, userId: c.get('user').id },
      'slack test message sent',
    );
    return c.json({ ok: true as const }, 200);
  });
}
