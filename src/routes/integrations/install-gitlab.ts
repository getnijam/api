import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { buildAuthorizeUrl } from '../../services/scm/gitlab/oauth.js';
import { signState } from '../../services/scm/gitlab/state.js';
import type { AppEnv } from '../../lib/types.js';
import { GitLabInstallUrlResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/integrations/gitlab/install',
  operationId: 'installOrgGitlab',
  tags: ['integrations'],
  summary: 'Begin the GitLab OAuth connect, returns the consent URL to redirect the admin to',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitLabInstallUrlResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
    503: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'GitLab not configured' },
  },
});

export function registerInstallOrgGitlab(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const user = c.get('user');
    await assertOrgAdmin(user.id, orgId);
    // The signed state binds this connect to (org, user) and derives the PKCE
    // verifier; the callback re-verifies it and re-asserts admin (it is unauthenticated).
    const url = buildAuthorizeUrl(signState({ orgId, userId: user.id }));
    c.get('log').info(
      { event: 'integration.gitlab.install_started', orgId, userId: user.id },
      'gitlab connect started',
    );
    return c.json({ url }, 200);
  });
}
