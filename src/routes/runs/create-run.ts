import { createRoute } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb, recordRunLocation } from '../../db/data-db.js';
import { projects, runs } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireIngestKey } from '../../middleware/require-ingest-key.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import { dispatchRunStarted } from '../../services/github-dispatch.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateRunBody, RunCreatedResponse } from './schemas.js';

const createRunRoute = createRoute({
  method: 'post',
  path: '/v1/runs',
  operationId: 'createRun',
  tags: ['runs'],
  summary: 'Open a test run (called by the reporter at the start of a run)',
  middleware: [requireIngestKey] as const,
  request: { body: { content: { 'application/json': { schema: CreateRunBody } } } },
  responses: {
    201: { content: { 'application/json': { schema: RunCreatedResponse } }, description: 'Created' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or missing API key' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Project not found' },
  },
});

export function registerCreateRun(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createRunRoute, async (c) => {
    const body = c.req.valid('json');
    const key = c.get('secretKey');

    // Projects + run data live in the org's data DB (the tenant DB under BYOC); the key
    // gives us the org, so resolve the data DB first and read/write everything through it.
    const dataDb = await getDataDb(key.orgId);

    const project = await dataDb.query.projects.findFirst({ where: eq(projects.id, body.projectId) });
    // Unknown project, or a project this key isn't scoped to → same 404
    // (a key must not be able to probe which project UUIDs exist elsewhere).
    if (!project || !keyAllowsProject(key, project)) {
      return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    }

    // Shard clubbing: all matrix shards of one CI run share this key, so the first
    // shard inserts the run and the rest get the same id back. `<ciRunId>#<attempt>`
    // keeps re-runs (same run id, new attempt) separate. No CI id → null key →
    // one run per process (NULLs are distinct in the unique index).
    const attempt = body.ciRunAttempt ?? '1';
    const groupKey = body.ciRunId ? `${body.ciRunId}#${attempt}` : null;
    // First-class attempt column for ordering/grouping attempts of one ciRunId in
    // the clubbed UI view. Parse the string the CI env provides; null when non-CI
    // or unparseable (grouping then falls back to startedAt order).
    const ciRunAttempt = body.ciRunId ? Number.parseInt(attempt, 10) || null : null;

    const [inserted] = await dataDb
      .insert(runs)
      .values({
        projectId: body.projectId,
        environment: body.environment,
        startedAt: new Date(body.startedAt),
        commitSha: body.commitSha,
        branch: body.branch,
        prNumber: body.prNumber,
        repository: body.repository,
        authorEmail: body.authorEmail,
        authorName: body.authorName,
        triggeredBy: body.triggeredBy,
        ciProvider: body.ciProvider,
        ciRunId: body.ciRunId,
        ciRunUrl: body.ciRunUrl,
        ciRunAttempt,
        partialRerun: body.partialRerun ?? false,
        groupKey,
        shardTotal: body.shardTotal,
      })
      .onConflictDoNothing({ target: [runs.projectId, runs.groupKey] })
      .returning();

    // Conflict → another shard already opened this run; fetch the shared id.
    const run =
      inserted ??
      (groupKey
        ? await dataDb.query.runs.findFirst({
            where: and(eq(runs.projectId, body.projectId), eq(runs.groupKey, groupKey)),
          })
        : undefined);

    if (!run) return c.json(apiError('PROJECT_NOT_FOUND'), 404);

    // Only the shard that opened the run records its control-side routing stub (so flat
    // session reads can resolve the org). Shard joiners reuse the run whose stub already
    // exists. Idempotent, so a retried create is safe.
    if (inserted) await recordRunLocation(inserted.id, inserted.projectId, key.orgId);

    // Only the shard that actually opened the run posts the in-progress PR check
    // (fire-and-forget, soft-fail, never blocks ingestion).
    if (inserted) void dispatchRunStarted({ run: inserted, project });

    // A short run link, returned so the reporter can print a clickable line in CI
    // logs without the long 3-UUID path (GitHub truncates that). `/r/:runId` is a
    // web route that resolves the run's org/project and redirects to the full
    // dashboard URL. WEB_URL is the same origin used for email/Slack links.
    const webBase = (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
    const url = `${webBase}/r/${run.id}`;
    c.get('log').info(
      {
        event: 'ingest.run.created',
        orgId: project.orgId,
        projectId: project.id,
        runId: run.id,
        created: Boolean(inserted),
      },
      inserted ? 'ingestion started, run created' : 'ingestion joined existing run (shard)',
    );
    return c.json({ id: run.id, url }, 201);
  });
}
