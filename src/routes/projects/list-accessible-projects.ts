import { createRoute, z } from '@hono/zod-openapi';
import { desc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { projects } from '../../db/schema/index.js';
import type { Project, SecretKey } from '../../db/schema/index.js';
import { getDataDb } from '../../db/data-db.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireReadAccess } from '../../middleware/require-read-access.js';
import { listUserOrgs } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';

/**
 * Lean project shape for integrations (no stats/chart rollup, this is the
 * "what can this credential see" bootstrap call, e.g. the MCP server's
 * get_projects tool resolves "my project" into an id with it).
 */
const AccessibleProject = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi('AccessibleProject');

const AccessibleProjectsResponse = z
  .object({ projects: z.array(AccessibleProject) })
  .openapi('AccessibleProjectsResponse');

const listAccessibleProjectsRoute = createRoute({
  method: 'get',
  path: '/v1/projects',
  operationId: 'listAccessibleProjects',
  tags: ['projects'],
  summary: 'List the projects the caller (session or secret key) can access',
  middleware: [requireReadAccess] as const,
  responses: {
    200: {
      content: { 'application/json': { schema: AccessibleProjectsResponse } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
  },
});

function serializeAccessible(p: Project): z.infer<typeof AccessibleProject> {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    createdAt: p.createdAt.toISOString(),
  };
}

/** Projects a secret key can read: its whole org, or just its one project. */
async function projectsForKey(key: SecretKey): Promise<Project[]> {
  const dataDb = await getDataDb(key.orgId);
  if (key.scope === 'project') {
    if (!key.projectId) return [];
    const project = await dataDb.query.projects.findFirst({
      where: eq(projects.id, key.projectId),
    });
    return project ? [project] : [];
  }
  return dataDb.query.projects.findMany({
    where: eq(projects.orgId, key.orgId),
    orderBy: [desc(projects.createdAt)],
  });
}

/** Projects a session user can read: every project in every org they belong to. */
async function projectsForUser(userId: string): Promise<Project[]> {
  // Membership resolution stays on the control DB; each org's projects then come
  // from that org's data DB (which may be its own tenant DB under BYOC).
  const orgs = await listUserOrgs(userId);
  if (orgs.length === 0) return [];
  const perOrg = await Promise.all(
    orgs.map(async (o) => {
      const dataDb = await getDataDb(o.org.id);
      return dataDb.query.projects.findMany({
        where: eq(projects.orgId, o.org.id),
        orderBy: [desc(projects.createdAt)],
      });
    }),
  );
  // Merge the per-org lists back into one newest-first list across all orgs,
  // preserving the single cross-org query's ordering.
  return perOrg.flat().sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

export function registerListAccessibleProjects(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listAccessibleProjectsRoute, async (c) => {
    const key = c.get('secretKey');
    const rows = key ? await projectsForKey(key) : await projectsForUser(c.get('user').id);
    return c.json({ projects: rows.map(serializeAccessible) }, 200);
  });
}
