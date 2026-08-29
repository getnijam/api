import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { projectGithubSettings } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { getProjectGithubSetting, getOrgInstallation } from '../../services/scm/github/config.js';
import type { AppEnv } from '../../lib/types.js';
import {
  UpdateProjectGitHubBody,
  ProjectGitHubResponse,
  serializeProjectGitHub,
} from './schemas.js';

const route = createRoute({
  method: 'put',
  path: '/v1/projects/{projectId}/integrations/github',
  operationId: 'updateProjectGithubSettings',
  tags: ['integrations'],
  summary: "Set a project's GitHub posting (mute / branch allow-list)",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ projectId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateProjectGitHubBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: ProjectGitHubResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerUpdateProjectGithub(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { projectId } = c.req.valid('param');
    const body = c.req.valid('json');

    // Anti-enumeration: non-members get the project's own 404; non-admin members 403.
    // Org resolves from the control-side routing stub (project lives in its data DB under BYOC).
    const orgId = await resolveOrgForProject(projectId);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, orgId);
    if (!member) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    if (member.role !== 'admin') throw new HttpError(403, 'FORBIDDEN');

    // Dedupe (preserve order), the allow-list is a set; empty = every branch.
    const branches = [...new Set(body.branches ?? [])];

    const dataDb = await getDataDb(orgId);
    await dataDb
      .insert(projectGithubSettings)
      .values({ projectId, enabled: body.enabled, branches })
      .onConflictDoUpdate({
        target: projectGithubSettings.projectId,
        set: { enabled: body.enabled, branches, updatedAt: new Date() },
      });

    const [setting, installation] = await Promise.all([
      getProjectGithubSetting(projectId),
      getOrgInstallation(orgId),
    ]);
    c.get('log').info(
      { event: 'integration.project.github.updated', projectId, userId: c.get('user').id },
      'project github settings updated',
    );
    return c.json(serializeProjectGitHub(setting, installation), 200);
  });
}
