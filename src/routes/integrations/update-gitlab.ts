import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { gitlabConnections } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgConnection, gitlabConfigured } from '../../services/scm/gitlab/config.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateGitLabBody, GitLabStatusResponse, serializeGitLabStatus } from './schemas.js';

const route = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}/integrations/gitlab',
  operationId: 'updateOrgGitlabIntegration',
  tags: ['integrations'],
  summary: 'Update GitLab posting behaviour (commit status / MR note)',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateGitLabBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: GitLabStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not connected' },
  },
});

export function registerUpdateOrgGitlab(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId);

    const existing = await getOrgConnection(orgId);
    if (!existing) throw new HttpError(409, 'GITLAB_NOT_CONNECTED');

    const set: Partial<typeof gitlabConnections.$inferInsert> = { updatedAt: new Date() };
    if (body.postStatuses !== undefined) set.postStatuses = body.postStatuses;
    if (body.postComments !== undefined) set.postComments = body.postComments;

    const dataDb = await getDataDb(orgId);
    const [updated] = await dataDb
      .update(gitlabConnections)
      .set(set)
      .where(eq(gitlabConnections.orgId, orgId))
      .returning();

    c.get('log').info(
      { event: 'integration.gitlab.updated', orgId, userId: c.get('user').id },
      'gitlab settings updated',
    );
    return c.json(serializeGitLabStatus(updated!, gitlabConfigured(), true), 200);
  });
}
