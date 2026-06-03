import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import { getProjectSetting, getOrgIntegration } from '../../services/slack-config.js';
import type { AppEnv } from '../../lib/types.js';
import { ProjectSlackResponse, serializeProjectSlack } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/integrations/slack',
  operationId: 'getProjectSlackSettings',
  tags: ['integrations'],
  summary: "A project's Slack routing override + resolved effective channel",
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: ProjectSlackResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetProjectSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { projectId } = c.req.valid('param');
    const project = await findProjectForMember(projectId, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const [setting, integration] = await Promise.all([
      getProjectSetting(projectId),
      getOrgIntegration(project.orgId),
    ]);
    return c.json(serializeProjectSlack(setting, integration), 200);
  });
}
