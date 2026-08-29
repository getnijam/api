import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { gitlabConnections } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { GitLabOkResponse } from './schemas.js';

const route = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/integrations/gitlab',
  operationId: 'disconnectOrgGitlab',
  tags: ['integrations'],
  summary: 'Disconnect GitLab (revoke the app in GitLab to fully withdraw access)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitLabOkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerDisconnectOrgGitlab(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);
    // Dropping the row destroys our copy of the tokens, which is what stops the
    // posting. The authorization itself stays listed under the user's GitLab
    // applications until they revoke it there (we can't revoke on their behalf).
    const dataDb = await getDataDb(orgId);
    await dataDb.delete(gitlabConnections).where(eq(gitlabConnections.orgId, orgId));
    c.get('log').info(
      { event: 'integration.gitlab.disconnected', orgId, userId: c.get('user').id },
      'gitlab disconnected',
    );
    return c.json({ ok: true as const }, 200);
  });
}
