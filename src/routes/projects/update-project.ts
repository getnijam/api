import { createRoute, z } from '@hono/zod-openapi';
import { desc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { projects, runs } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import {
  UpdateProjectBody,
  ProjectSummary,
  serializeProject,
  buildProjectRollup,
  blankToNull,
} from './schemas.js';

const updateProjectRoute = createRoute({
  method: 'patch',
  path: '/v1/projects/{id}',
  operationId: 'updateProject',
  tags: ['projects'],
  summary: 'Update a project the current user can access (via org membership)',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { 'application/json': { schema: UpdateProjectBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: ProjectSummary } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerUpdateProject(app: OpenAPIHono<AppEnv>): void {
  app.openapi(updateProjectRoute, async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    // Not-found and not-a-member are indistinguishable (anti-enumeration).
    const existing = await findProjectForMember(id, c.get('user').id);
    if (!existing) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    const dataDb = await getDataDb(existing.orgId);
    const [project] = await dataDb
      .update(projects)
      .set({
        name: body.name.trim(),
        description: blankToNull(body.description),
        icon: body.icon ?? null,
        color: body.color ?? null,
        updatedAt: new Date(),
      })
      .where(eq(projects.id, id))
      .returning();

    const runRows = await dataDb
      .select()
      .from(runs)
      .where(eq(runs.projectId, id))
      .orderBy(desc(runs.startedAt));

    c.get('log').info({ event: 'project.updated', projectId: id, userId: c.get('user').id }, 'project updated');
    return c.json(serializeProject(project!, buildProjectRollup(runRows, runRows.length)), 200);
  });
}
