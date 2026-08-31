import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { listQuarantine } from '../../services/quarantine.js';
import type { AppEnv } from '../../lib/types.js';
import { QuarantineListResponse, serializeQuarantineEntry } from './schemas.js';

const listQuarantineRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/quarantine',
  operationId: 'listProjectQuarantine',
  tags: ['projects'],
  summary: 'List the tests quarantined in this project',
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: QuarantineListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListProjectQuarantine(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listQuarantineRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    // Resolve the owning org from the control-side routing stub (the project row lives
    // in the org's data DB under BYOC). Missing stub or non-member → 404, not 403.
    const orgId = await resolveOrgForProject(projectId);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    if (!(await getMembership(c.get('user').id, orgId))) {
      return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    }

    // Any member can SEE what is quarantined; only an admin can change it. A silent
    // quarantine would defeat the point of moving it out of the repo.
    const dataDb = await getDataDb(orgId);
    const entries = await listQuarantine(dataDb, projectId);
    return c.json({ entries: entries.map(serializeQuarantineEntry) }, 200);
  });
}
