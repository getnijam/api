import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { findProjectForMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { RunFiltersResponse } from './schemas.js';

const runFiltersRoute = createRoute({
  method: 'get',
  path: '/v1/projects/{projectId}/runs/filters',
  operationId: 'getProjectRunFilters',
  tags: ['runs'],
  summary: "Distinct branches + authors for a project's runs (for the filter selects)",
  middleware: [requireAuth] as const,
  request: { params: z.object({ projectId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: RunFiltersResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerListRunFilters(app: OpenAPIHono<AppEnv>): void {
  app.openapi(runFiltersRoute, async (c) => {
    const { projectId } = c.req.valid('param');

    const project = await findProjectForMember(projectId, c.get('user').id);
    if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Run data lives in the project's org data DB (control today).
    const dataDb = await getDataDb(project.orgId);

    const branchRows = await dataDb
      .selectDistinct({ branch: runs.branch })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), isNotNull(runs.branch)))
      .orderBy(runs.branch);

    // One row per author email (DISTINCT ON), carrying a display name.
    const userRows = await dataDb
      .selectDistinctOn([runs.authorEmail], { email: runs.authorEmail, name: runs.authorName })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), isNotNull(runs.authorEmail)))
      .orderBy(runs.authorEmail);

    // Distinct environments (incl. the null row, so we can flag "unset").
    const envRows = await dataDb
      .selectDistinct({ environment: runs.environment })
      .from(runs)
      .where(eq(runs.projectId, projectId))
      .orderBy(runs.environment);

    return c.json(
      {
        branches: branchRows.map((r) => r.branch!).filter(Boolean),
        users: userRows
          .filter((r) => r.email !== null)
          .map((r) => ({ email: r.email!, name: r.name })),
        environments: envRows
          .map((r) => r.environment)
          .filter((e): e is string => e !== null),
        hasUnset: envRows.some((r) => r.environment === null),
      },
      200,
    );
  });
}
