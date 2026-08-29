import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { buildInstallUrl } from '../../services/scm/github/app.js';
import { signState } from '../../services/scm/github/state.js';
import type { AppEnv } from '../../lib/types.js';
import { GitHubInstallUrlResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/integrations/github/install',
  operationId: 'installOrgGithub',
  tags: ['integrations'],
  summary: 'Begin GitHub App install, returns the URL to redirect the admin to',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitHubInstallUrlResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'GitHub not configured' },
  },
});

export function registerInstallOrgGithub(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const user = c.get('user');
    await assertOrgAdmin(user.id, orgId);
    // The signed state binds this install to (org, user); the setup callback
    // re-verifies it and re-asserts admin before storing (the callback is unauthenticated).
    const url = buildInstallUrl(signState({ orgId, userId: user.id }));
    c.get('log').info(
      { event: 'integration.github.install_started', orgId, userId: user.id },
      'github install started',
    );
    return c.json({ url }, 200);
  });
}
