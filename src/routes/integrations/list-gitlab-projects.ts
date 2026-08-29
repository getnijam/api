import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgConnection } from '../../services/scm/gitlab/config.js';
import { listProjects } from '../../services/scm/gitlab/api.js';
import { withGitlabToken } from '../../services/scm/gitlab/token.js';
import type { AppEnv } from '../../lib/types.js';
import { GitLabProjectsResponse } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/gitlab/projects',
  operationId: 'listOrgGitlabProjects',
  tags: ['integrations'],
  summary: 'Projects the connected GitLab user can access (for display)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitLabProjectsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not connected' },
  },
});

export function registerListOrgGitlabProjects(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);

    const connection = await getOrgConnection(orgId);
    if (!connection) throw new HttpError(409, 'GITLAB_NOT_CONNECTED');

    const projects = await withGitlabToken(orgId, (token) => listProjects(token));
    return c.json({ projects }, 200);
  });
}
