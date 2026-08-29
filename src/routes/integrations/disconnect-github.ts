import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { githubInstallations } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import { clearInstallationOwner } from '../../services/scm/github/config.js';
import type { AppEnv } from '../../lib/types.js';
import { GitHubOkResponse } from './schemas.js';

const route = createRoute({
  method: 'delete',
  path: '/v1/orgs/{orgId}/integrations/github',
  operationId: 'disconnectOrgGithub',
  tags: ['integrations'],
  summary: 'Disconnect GitHub (removes the connection; uninstall the app in GitHub to fully revoke)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: GitHubOkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  },
});

export function registerDisconnectOrgGithub(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgAdmin(c.get('user').id, orgId);
    // We only drop our record, the GitHub App stays installed until the user removes
    // it from their GitHub org/repo settings (we can't uninstall on their behalf).
    const dataDb = await getDataDb(orgId);
    await dataDb.delete(githubInstallations).where(eq(githubInstallations.orgId, orgId));
    // Release the control-side ownership claim so the installation can be re-linked.
    await clearInstallationOwner(orgId);
    c.get('log').info(
      { event: 'integration.github.disconnected', orgId, userId: c.get('user').id },
      'github disconnected',
    );
    return c.json({ ok: true as const }, 200);
  });
}
