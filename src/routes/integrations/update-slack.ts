import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { slackIntegrations } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgIntegration } from '../../services/slack-config.js';
import { slackConfigured } from '../../services/slack.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateSlackBody, SlackStatusResponse, serializeSlackStatus } from './schemas.js';

const route = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}/integrations/slack',
  operationId: 'updateOrgSlackIntegration',
  tags: ['integrations'],
  summary: 'Update Slack routing/behaviour (default channel, trigger, detail, layout)',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateSlackBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: SlackStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found / not connected' },
  },
});

export function registerUpdateOrgSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId);

    const existing = await getOrgIntegration(orgId);
    if (!existing) throw new HttpError(409, 'SLACK_NOT_CONNECTED');

    const set: Partial<typeof slackIntegrations.$inferInsert> = { updatedAt: new Date() };
    if (body.defaultChannelId !== undefined) {
      set.defaultChannelId = body.defaultChannelId;
      set.defaultChannelName = body.defaultChannelName ?? body.defaultChannelId;
    }
    if (body.triggerMode !== undefined) set.triggerMode = body.triggerMode;
    if (body.detailLevel !== undefined) set.detailLevel = body.detailLevel;
    if (body.layout !== undefined) set.layout = body.layout;

    const dataDb = await getDataDb(orgId);
    const [updated] = await dataDb
      .update(slackIntegrations)
      .set(set)
      .where(eq(slackIntegrations.orgId, orgId))
      .returning();

    // Caller is asserted admin above, so surface the full status (incl. lastError).
    c.get('log').info(
      { event: 'integration.slack.updated', orgId, userId: c.get('user').id },
      'slack settings updated',
    );
    return c.json(serializeSlackStatus(updated!, slackConfigured(), true), 200);
  });
}
