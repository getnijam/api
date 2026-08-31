import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { inArray } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { getMembership } from '../../services/org.js';
import { listQuarantine, quarantineHistories } from '../../services/quarantine.js';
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
    if (entries.length === 0) return c.json({ entries: [] }, 200);

    // Who quarantined it lives in the CONTROL plane (`users`), while the entries live in
    // the org's data DB, which under BYOC is a different database entirely. So this is a
    // deliberate second query against `db`, joined in app code, never a SQL join.
    const actorIds = [...new Set(entries.map((e) => e.quarantinedByUserId).filter((id) => id !== null))];
    const actorRows = actorIds.length
      ? await db.query.users.findMany({
          where: inArray(users.id, actorIds),
          columns: { id: true, name: true, email: true },
        })
      : [];
    const actorById = new Map(actorRows.map((u) => [u.id, u]));

    const histories = await quarantineHistories(
      dataDb,
      projectId,
      entries.map((e) => e.testId),
    );

    return c.json(
      {
        entries: entries.map((e) => {
          const h = histories.get(e.testId);
          return serializeQuarantineEntry(e, {
            actor: e.quarantinedByUserId ? (actorById.get(e.quarantinedByUserId) ?? null) : null,
            history: h?.entries ?? [],
            consecutivePasses: h?.consecutivePasses ?? 0,
          });
        }),
      },
      200,
    );
  });
}
