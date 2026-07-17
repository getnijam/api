import { createRoute, z } from '@hono/zod-openapi';
import { desc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { runs } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { ProjectSummary, serializeProject, buildProjectRollup } from './schemas.js';

const getProjectRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{id}',
  operationId: 'getProject',
  tags: ['projects'],
  summary: 'Get a project the current user can access (via org membership)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: ProjectSummary } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerGetProject(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getProjectRoute, async (c) => {
    const { id } = c.req.valid('param');
    // Not-found and not-a-member are indistinguishable (anti-enumeration).
    const project = await findProjectForMember(id, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const dataDb = await getDataDb(project.orgId);
    const runRows = await dataDb
      .select()
      .from(runs)
      .where(eq(runs.projectId, project.id))
      .orderBy(desc(runs.startedAt));

    return c.json(serializeProject(project, buildProjectRollup(runRows, runRows.length)), 200);
  });
}
