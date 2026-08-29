import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import { getProjectGitlabSetting, getOrgConnection } from '../../services/scm/gitlab/config.js';
import type { AppEnv } from '../../lib/types.js';
import { ProjectGitLabResponse, serializeProjectGitLab } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/integrations/gitlab',
  operationId: 'getProjectGitlabSettings',
  tags: ['integrations'],
  summary: "A project's GitLab posting override",
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: ProjectGitLabResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetProjectGitlab(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { projectId } = c.req.valid('param');
    const project = await findProjectForMember(projectId, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const [setting, connection] = await Promise.all([
      getProjectGitlabSetting(projectId),
      getOrgConnection(project.orgId),
    ]);
    return c.json(serializeProjectGitLab(setting, connection), 200);
  });
}
