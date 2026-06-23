import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { buildInstallUrl } from '../../services/slack.js';
import { signState } from '../../services/slack-state.js';
import type { AppEnv } from '../../lib/types.js';
import { SlackInstallUrlResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/integrations/slack/install',
  operationId: 'installOrgSlack',
  tags: ['integrations'],
  summary: 'Begin Slack OAuth — returns the consent URL to redirect the admin to',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: SlackInstallUrlResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Slack not configured' },
  },
});

export function registerInstallOrgSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const user = c.get('user');
    await assertOrgAdmin(user.id, orgId);
    // The signed state binds this install to (org, user); the callback re-verifies
    // it and re-asserts admin before storing anything (the callback is unauthenticated).
    const url = buildInstallUrl(signState({ orgId, userId: user.id }));
    c.get('log').info(
      { event: 'integration.slack.install_started', orgId, userId: user.id },
      'slack install started',
    );
    return c.json({ url }, 200);
  });
}
