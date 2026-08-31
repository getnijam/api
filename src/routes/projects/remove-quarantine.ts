import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { quarantinedTests } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { getMembership } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';

const OkResponse = z.object({ ok: z.literal(true) }).openapi('QuarantineRemovedResponse');

const removeQuarantineRoute = createRoute({
  method: 'delete',
  path: '/v1/projects/{projectId}/quarantine/{testId}',
  operationId: 'removeProjectQuarantine',
  tags: ['projects'],
  summary: 'Take a test out of quarantine so its failures count as failures again (admin only)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ projectId: z.string().uuid(), testId: z.string().min(1) }),
  },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Removed' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerRemoveProjectQuarantine(app: OpenAPIHono<AppEnv>): void {
  app.openapi(removeQuarantineRoute, async (c) => {
    const { projectId, testId } = c.req.valid('param');
    const orgId = await resolveOrgForProject(projectId);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, orgId);
    if (!member) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    if (member.role !== 'admin') return c.json(apiError('FORBIDDEN'), 403);

    const dataDb = await getDataDb(orgId);
    // Removing is idempotent: a no-op delete still returns ok. Past runs keep their
    // snapshotted verdict either way, so nothing already reported changes here.
    await dataDb
      .delete(quarantinedTests)
      .where(and(eq(quarantinedTests.projectId, projectId), eq(quarantinedTests.testId, testId)));

    c.get('log').info(
      { event: 'quarantine.removed', projectId, orgId, testId },
      'test taken out of quarantine',
    );
    return c.json({ ok: true } as const, 200);
  });
}
