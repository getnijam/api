import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { projectGitlabSettings } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { getProjectGitlabSetting, getOrgConnection } from '../../services/scm/gitlab/config.js';
import type { AppEnv } from '../../lib/types.js';
import {
  UpdateProjectGitLabBody,
  ProjectGitLabResponse,
  serializeProjectGitLab,
} from './schemas.js';

const route = createRoute({
  method: 'put',
  path: '/v1/projects/{projectId}/integrations/gitlab',
  operationId: 'updateProjectGitlabSettings',
  tags: ['integrations'],
  summary: "Set a project's GitLab posting (mute / branch allow-list)",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ projectId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateProjectGitLabBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: ProjectGitLabResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerUpdateProjectGitlab(app: OpenAPIHono<AppEnv>): void {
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
      .insert(projectGitlabSettings)
      .values({ projectId, enabled: body.enabled, branches })
      .onConflictDoUpdate({
        target: projectGitlabSettings.projectId,
        set: { enabled: body.enabled, branches, updatedAt: new Date() },
      });

    const [setting, connection] = await Promise.all([
      getProjectGitlabSetting(projectId),
      getOrgConnection(orgId),
    ]);
    c.get('log').info(
      { event: 'integration.project.gitlab.updated', projectId, userId: c.get('user').id },
      'project gitlab settings updated',
    );
    return c.json(serializeProjectGitLab(setting, connection), 200);
  });
}
