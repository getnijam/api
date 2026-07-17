import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { projectSlackSettings } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { getProjectSetting, getOrgIntegration } from '../../services/slack-config.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateProjectSlackBody, ProjectSlackResponse, serializeProjectSlack } from './schemas.js';

const route = createRoute({
  method: 'put',
  path: '/v1/projects/{projectId}/integrations/slack',
  operationId: 'updateProjectSlackSettings',
  tags: ['integrations'],
  summary: "Set a project's Slack channel override / mute",
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ projectId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateProjectSlackBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: ProjectSlackResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerUpdateProjectSlack(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { projectId } = c.req.valid('param');
    const body = c.req.valid('json');

    // Anti-enumeration: non-members get the project's own 404; members who aren't
    // admins get 403. Org resolves from the control-side routing stub (the project row
    // lives in the org's data DB under BYOC).
    const orgId = await resolveOrgForProject(projectId);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, orgId);
    if (!member) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    if (member.role !== 'admin') throw new HttpError(403, 'FORBIDDEN');

    const channelId = body.channelId ?? null;
    const channelName = channelId ? (body.channelName ?? channelId) : null;
    // Dedupe (preserve order), the allow-list is a set; empty = every branch.
    const branches = [...new Set(body.branches ?? [])];

    const dataDb = await getDataDb(orgId);
    await dataDb
      .insert(projectSlackSettings)
      .values({ projectId, enabled: body.enabled, channelId, channelName, branches })
      .onConflictDoUpdate({
        target: projectSlackSettings.projectId,
        set: { enabled: body.enabled, channelId, channelName, branches, updatedAt: new Date() },
      });

    const [setting, integration] = await Promise.all([
      getProjectSetting(projectId),
      getOrgIntegration(orgId),
    ]);
    c.get('log').info(
      { event: 'integration.project.slack.updated', projectId, userId: c.get('user').id },
      'project slack settings updated',
    );
    return c.json(serializeProjectSlack(setting, integration), 200);
  });
}
