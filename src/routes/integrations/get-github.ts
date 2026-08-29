import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { getOrgInstallation } from '../../services/scm/github/config.js';
import { githubConfigured } from '../../services/scm/github/app.js';
import type { AppEnv } from '../../lib/types.js';
import { GitHubStatusResponse, serializeGitHubStatus } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/github',
  operationId: 'getOrgGithubIntegration',
  tags: ['integrations'],
  summary: 'GitHub App connection status + config for an org',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitHubStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetOrgGithub(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const member = await assertOrgMember(c.get('user').id, orgId); // 404 for non-members
    const installation = await getOrgInstallation(orgId);
    return c.json(
      serializeGitHubStatus(installation, githubConfigured(), member.role === 'admin'),
      200,
    );
  });
}
