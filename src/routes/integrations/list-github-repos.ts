import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgInstallation } from '../../services/scm/github/config.js';
import { getInstallationOctokit } from '../../services/scm/github/app.js';
import { listInstallationRepos } from '../../services/scm/github/api.js';
import type { AppEnv } from '../../lib/types.js';
import { GitHubReposResponse } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/github/repos',
  operationId: 'listOrgGithubRepos',
  tags: ['integrations'],
  summary: 'Repositories the installed GitHub App can access (for display)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitHubReposResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not connected' },
  },
});

export function registerListOrgGithubRepos(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);

    const installation = await getOrgInstallation(orgId);
    if (!installation) throw new HttpError(409, 'GITHUB_NOT_CONNECTED');

    const octokit = await getInstallationOctokit(installation.installationId);
    const repositories = await listInstallationRepos(octokit);
    return c.json({ repositories }, 200);
  });
}
