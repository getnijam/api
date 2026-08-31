import { createRoute, z } from '@hono/zod-openapi';
import { and, desc, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, resolveOrgForProject } from '../../db/data-db.js';
import { quarantinedTests, runs, testExecutions } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { getMembership } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { AddQuarantineBody, QuarantineEntry, serializeQuarantineEntry } from './schemas.js';

const addQuarantineRoute = createRoute({
  method: 'post',
  path: '/v1/projects/{projectId}/quarantine',
  operationId: 'addProjectQuarantine',
  tags: ['projects'],
  summary: 'Quarantine a test so its failures no longer mark a run as failed (admin only)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ projectId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: AddQuarantineBody } } },
  },
  responses: {
    200: { content: { 'application/json': { schema: QuarantineEntry } }, description: 'Quarantined' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerAddProjectQuarantine(app: OpenAPIHono<AppEnv>): void {
  app.openapi(addQuarantineRoute, async (c) => {
    const { projectId } = c.req.valid('param');
    const body = c.req.valid('json');
    const orgId = await resolveOrgForProject(projectId);
    if (!orgId) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    const member = await getMembership(c.get('user').id, orgId);
    if (!member) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    // Quarantining changes whether future runs block a merge, so it is a merge-gate
    // control, not a display preference.
    if (member.role !== 'admin') return c.json(apiError('FORBIDDEN'), 403);

    const dataDb = await getDataDb(orgId);

    // Fill file/title from the test's most recent execution when the caller did not send
    // them. They are not the key, they are what makes the entry legible: Playwright's
    // testId is an opaque hash, so without them the quarantine list is unreadable.
    let file = body.file ?? null;
    let title = body.title ?? null;
    if (!file || !title) {
      const [recent] = await dataDb
        .select({ file: testExecutions.file, title: testExecutions.title })
        .from(testExecutions)
        .innerJoin(runs, eq(runs.id, testExecutions.runId))
        .where(and(eq(runs.projectId, projectId), eq(testExecutions.testId, body.testId)))
        .orderBy(desc(testExecutions.createdAt))
        .limit(1);
      file = file ?? recent?.file ?? null;
      title = title ?? recent?.title ?? null;
    }

    // Re-quarantining an already-quarantined test refreshes its note rather than
    // erroring: the UI should be idempotent here, not punish a double click.
    const [entry] = await dataDb
      .insert(quarantinedTests)
      .values({
        projectId,
        testId: body.testId,
        file,
        title,
        reason: body.reason ?? null,
        quarantinedByUserId: c.get('user').id,
      })
      .onConflictDoUpdate({
        target: [quarantinedTests.projectId, quarantinedTests.testId],
        set: { file, title, reason: body.reason ?? null, updatedAt: new Date() },
      })
      .returning();

    c.get('log').info(
      { event: 'quarantine.added', projectId, orgId, testId: body.testId },
      'test quarantined',
    );
    return c.json(serializeQuarantineEntry(entry!), 200);
  });
}
