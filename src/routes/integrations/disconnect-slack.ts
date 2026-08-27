import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { slackIntegrations } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgIntegration, decryptBotToken } from '../../services/slack-config.js';
import { revokeToken } from '../../services/slack.js';
import type { AppEnv } from '../../lib/types.js';
import { SlackOkResponse } from './schemas.js';

const route = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/integrations/slack',
  operationId: 'disconnectOrgSlack',
  tags: ['integrations'],
  summary: 'Disconnect Slack (revokes the token and removes the connection)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: SlackOkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerDisconnectOrgSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);

    const existing = await getOrgIntegration(orgId);
    if (existing) {
      // Best-effort revoke (never blocks the disconnect). The decrypt itself can
      // throw if the encryption key rotated, swallow it so an org is never stuck
      // permanently connected; the row is dropped regardless.
      try {
        await revokeToken(decryptBotToken(existing));
      } catch {
        // can't decrypt/revoke, disconnect anyway
      }
      const dataDb = await getDataDb(orgId);
      await dataDb.delete(slackIntegrations).where(eq(slackIntegrations.orgId, orgId));
    }
    c.get('log').info(
      { event: 'integration.slack.disconnected', orgId, userId: c.get('user').id },
      'slack disconnected',
    );
    return c.json({ ok: true as const }, 200);
  });
}
