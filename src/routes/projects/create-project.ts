import { createRoute, z } from '@hono/zod-openapi';
import { randomUUID } from 'node:crypto';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { projects } from '../../db/schema/index.js';
import { getDataDb, recordProjectLocation } from '../../db/data-db.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateProjectBody, ProjectSummary, serializeProject } from './schemas.js';

const createProjectRoute = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/projects',
  operationId: 'createProject',
  tags: ['projects'],
  summary: 'Create a project in an organization the current user belongs to',
  middleware: [requireAuth] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: CreateProjectBody } } },
  },
  responses: {
    201: { content: { 'application/json': { schema: ProjectSummary } }, description: 'Created' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
  },
});

export function registerCreateProject(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createProjectRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member

    // Write the control-side routing stub first (with an app-generated id), then insert
    // the rich project row into the org's data DB. Stub-first so a failure never leaves a
    // reachable-but-unrouteable project; a stub with no project row is harmless (reads 404).
    const projectId = randomUUID();
    await recordProjectLocation(projectId, orgId);

    const dataDb = await getDataDb(orgId);
    const [project] = await dataDb
      .insert(projects)
      .values({
        id: projectId,
        orgId,
        name: body.name,
        description: body.description,
        icon: body.icon,
        color: body.color,
        testFramework: body.testFramework,
      })
      .returning();

    c.get('log').info(
      { event: 'project.created', projectId: project!.id, orgId, userId: c.get('user').id },
      'project created',
    );
    return c.json(serializeProject(project!), 201);
  });
}
