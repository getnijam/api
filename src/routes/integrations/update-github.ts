import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { githubInstallations } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin } from '../../services/org.js';
import { getOrgInstallation } from '../../services/scm/github/config.js';
import { githubConfigured } from '../../services/scm/github/app.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateGitHubBody, GitHubStatusResponse, serializeGitHubStatus } from './schemas.js';

const route = createRoute({
  method: 'patch',
  path: '/v1/orgs/{orgId}/integrations/github',
  operationId: 'updateOrgGithubIntegration',
  tags: ['integrations'],
  summary: 'Update GitHub posting behaviour (checks / comments)',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateGitHubBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: GitHubStatusResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not connected' },
  },
});

export function registerUpdateOrgGithub(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgAdmin(c.get('user').id, orgId);

    const existing = await getOrgInstallation(orgId);
    if (!existing) throw new HttpError(409, 'GITHUB_NOT_CONNECTED');

    const set: Partial<typeof githubInstallations.$inferInsert> = { updatedAt: new Date() };
    if (body.postChecks !== undefined) set.postChecks = body.postChecks;
    if (body.postComments !== undefined) set.postComments = body.postComments;

    const dataDb = await getDataDb(orgId);
    const [updated] = await dataDb
      .update(githubInstallations)
      .set(set)
      .where(eq(githubInstallations.orgId, orgId))
      .returning();

    c.get('log').info(
      { event: 'integration.github.updated', orgId, userId: c.get('user').id },
      'github settings updated',
    );
    return c.json(serializeGitHubStatus(updated!, githubConfigured(), true), 200);
  });
}
