import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import { getOrgConnection, gitlabConfigured } from '../../services/scm/gitlab/config.js';
import type { AppEnv } from '../../lib/types.js';
import { GitLabStatusResponse, serializeGitLabStatus } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/integrations/gitlab',
  operationId: 'getOrgGitlabIntegration',
  tags: ['integrations'],
  summary: 'GitLab connection status + config for an org',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitLabStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerGetOrgGitlab(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const member = await assertOrgMember(c.get('user').id, orgId); // 404 for non-members
    const connection = await getOrgConnection(orgId);
    return c.json(
      serializeGitLabStatus(connection, gitlabConfigured(), member.role === 'admin'),
      200,
    );
  });
}
