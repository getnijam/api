import { createRoute, z } from '@hono/zod-openapi';
import { desc, eq, inArray } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { projects, runs } from '../../db/schema/index.js';
import type { Run } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { ProjectListResponse, serializeProject, buildProjectRollup } from './schemas.js';

const listOrgProjectsRoute = createRoute({
  method: 'get',
  path: '/v1/orgs/{orgId}/projects',
  operationId: 'listOrgProjects',
  tags: ['projects'],
  summary: 'List projects in an organization the current user belongs to',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: ProjectListResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
  },
});

export function registerListProjects(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listOrgProjectsRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member

    const dataDb = await getDataDb(orgId);
    const projectRows = await dataDb.query.projects.findMany({
      where: eq(projects.orgId, orgId),
      orderBy: [desc(projects.createdAt)],
    });
    if (projectRows.length === 0) return c.json({ projects: [] }, 200);

    // One pass over the org's runs (newest-first), grouped per project for the
    // card rollup. Fine at solo scale; swap to a windowed query if it grows.
    const runRows = await dataDb
      .select()
      .from(runs)
      .where(inArray(runs.projectId, projectRows.map((p) => p.id)))
      .orderBy(desc(runs.startedAt));

    const byProject = new Map<string, Run[]>();
    for (const r of runRows) {
      const arr = byProject.get(r.projectId);
      if (arr) arr.push(r);
      else byProject.set(r.projectId, [r]);
    }

    const out = projectRows.map((p) => {
      const rs = byProject.get(p.id) ?? [];
      return serializeProject(p, buildProjectRollup(rs, rs.length));
    });
    return c.json({ projects: out }, 200);
  });
}
