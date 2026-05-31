import { createRoute, z } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { projects } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';

const OkResponse = z.object({ ok: z.literal(true) }).openapi('ProjectDeletedResponse');

const deleteProjectRoute = createRoute({
  method: 'delete',
  path: '/v1/projects/{id}',
  operationId: 'deleteProject',
  tags: ['projects'],
  summary: 'Delete a project and all its runs (via org membership)',
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: OkResponse } }, description: 'Deleted' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerDeleteProject(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteProjectRoute, async (c) => {
    const { id } = c.req.valid('param');
    const existing = await findProjectForMember(id, c.get('user').id);
    if (!existing) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Runs → executions → attachments cascade via their FKs.
    await db.delete(projects).where(eq(projects.id, id));
    return c.json({ ok: true as const }, 200);
  });
}
