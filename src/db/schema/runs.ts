import { pgTable, text, integer, boolean, timestamp, uuid, index, unique } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { projects } from './projects.js';

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // running|passed|failed|timedout|interrupted|canceled. 'canceled' = abandoned
    // run auto-swept by the stale-run reaper (idle >1h, never finalized).
    status: text('status').notNull().default('running'),
    // Set true as soon as a failing execution arrives, lets the dashboard show a
    // running run as "Failing" (vs blue "Running") before it's finalized. Ignored
    // once the run reaches a terminal status.
    hadFailure: boolean('had_failure').notNull().default(false),
    environment: text('environment'),

    // Shard clubbing: all matrix shards of one CI run share a group_key
    // (e.g. `<ciRunId>#<attempt>`), so createRun get-or-creates a single run.
    // Null for non-CI runs → one run per process (NULLs are distinct in the
    // unique index). shardTotal/shardsReported drive completion: the run stays
    // 'running' until every shard index has finalized.
    groupKey: text('group_key'),
    shardTotal: integer('shard_total'),
    shardsReported: integer('shards_reported').array().notNull().default([]),

    // Planned suite, reported up front once the reporter knows its full test list
    // (POST /v1/runs/:id/plan), so the dashboard shows the true total and every spec
    // file immediately instead of a count that creeps up as tests finish. Summed /
    // unioned across shards (each shard plans its own slice). Null until reported.
    plannedTotal: integer('planned_total'),
    plannedFiles: text('planned_files').array(),

    // Git identity
    commitSha: text('commit_sha'),
    branch: text('branch'), // nullable, display "No Branch Info" when null; never store the literal
    prNumber: integer('pr_number'),
    repository: text('repository'),
    authorEmail: text('author_email'),
    authorName: text('author_name'),
    // Who kicked off the CI run (the actor/triggerer), distinct from the commit
    // author above. A username/login from GITHUB_ACTOR / GITLAB_USER_* /
    // CIRCLE_USERNAME (may be a bot, e.g. `github-actions[bot]`); null off-CI.
    triggeredBy: text('triggered_by'),

    // CI identity
    ciProvider: text('ci_provider'),
    ciRunId: text('ci_run_id'),
    ciRunUrl: text('ci_run_url'),
    // Re-run attempt of this CI run (GITHUB_RUN_ATTEMPT, or assigned by the
    // fetch-failed CLI on CIs without one). First-class column (the attempt is also
    // folded into group_key) so attempts of one ciRunId order/group for the clubbed
    // UI view. Null for non-CI runs.
    ciRunAttempt: integer('ci_run_attempt'),
    // True when this run re-executed only a filtered subset (the previous attempt's
    // failed tests), set by the reporter via NIJAM_RERUN. Drives the "re-run of
    // failed" UI tag; the run's own stats still reflect only what it ran.
    partialRerun: boolean('partial_rerun').notNull().default(false),

    // GitHub PR integration, set when the run's org has the GitHub App installed
    // and the run carries PR context. The check run is created "in progress" on run
    // start and updated to green/red on finalize; the comment is the sticky PR
    // comment we update each run. Stored as text, GitHub ids are large integers we
    // only ever echo back to the GitHub API.
    githubCheckRunId: text('github_check_run_id'),
    githubCommentId: text('github_comment_id'),

    // GitLab MR integration. The sticky merge-request note we update each run. There
    // is no status twin of githubCheckRunId: GitLab commit statuses are keyed by
    // (sha, name), so finalize re-POSTs the same name instead of updating an id.
    gitlabNoteId: text('gitlab_note_id'),

    // Lifecycle (timestamps come from the reporter payload, so no defaults)
    startedAt: timestamp('started_at').notNull(),
    finishedAt: timestamp('finished_at'),

    // Summary stats (from FinalizeRunPayload.stats)
    statTotal: integer('stat_total'),
    statPassed: integer('stat_passed'),
    statFailed: integer('stat_failed'),
    statSkipped: integer('stat_skipped'),
    statFlaky: integer('stat_flaky'),

    // How many of this run's failed tests were quarantined at the moment it finalized.
    // Unlike the stat_* family above this is SERVER-computed, not reported, and it is a
    // deliberate snapshot: removing a test from quarantine later must not rewrite what a
    // past run says it did. See plans/QUARANTINE_PLAN.md decision 3.
    quarantinedFailed: integer('quarantined_failed').notNull().default(0),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    startedAtIdx: index().on(t.startedAt),
    projectIdx: index().on(t.projectId),
    // Correlation key for shard clubbing. NULL group_key rows are distinct, so
    // only CI runs dedup; createRun upserts on this.
    groupKeyUnique: unique().on(t.projectId, t.groupKey),
    // Lookup all attempts of one CI run, for the clubbed UI view + fetch-failed.
    ciRunIdx: index().on(t.projectId, t.ciRunId),
  }),
);

export const testExecutions = pgTable(
  'test_executions',
  {
    // Client-provided id (from the reporter) so traces can be uploaded without a
    // server round-trip. No defaultRandom, validated as a uuid at the route.
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),

    // Playwright's stable test id is the primary stitch key; (file, title_path)
    // is the rename-tolerant fallback for cross-run trends (computed read-side later).
    testId: text('test_id').notNull(),
    title: text('title').notNull(),
    titlePath: text('title_path').array().notNull(),
    file: text('file').notNull(),
    projectName: text('project_name'),

    status: text('status').notNull(), // passed|failed|timedOut|skipped|interrupted
    durationMs: integer('duration_ms').notNull(),
    retry: integer('retry').notNull(),
    errorMessage: text('error_message'),
    // Which CI matrix shard produced this attempt (null = not sharded).
    shardIndex: integer('shard_index'),
    // 1-based source line of the test definition (from test.location.line); null
    // for runs reported before the reporter captured it.
    line: integer('line'),
    startedAt: timestamp('started_at').notNull(),

    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    runIdx: index().on(t.runId),
    testIdIdx: index().on(t.testId),
  }),
);

// Captured artifacts for one execution attempt (trace .zip, screenshots, video),
// each streamed to R2; the row holds the object key + content type for serving.
export const testAttachments = pgTable(
  'test_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    executionId: uuid('execution_id')
      .notNull()
      .references(() => testExecutions.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(), // trace | screenshot | video
    objectKey: text('object_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    name: text('name'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    executionIdx: index().on(t.executionId),
  }),
);

// Uploaded spec-file source, captured per (run, file) when the reporter's opt-in
// `uploadSource` is enabled. Lets the test detail render the latest version of a
// spec with line-highlighting. Content is small text; stored inline (not R2).
export const specSources = pgTable(
  'spec_sources',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    file: text('file').notNull(),
    content: text('content').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    runFileUnique: unique().on(t.runId, t.file),
  }),
);

export const runsRelations = relations(runs, ({ one, many }) => ({
  project: one(projects, { fields: [runs.projectId], references: [projects.id] }),
  executions: many(testExecutions),
}));

export const testExecutionsRelations = relations(testExecutions, ({ one, many }) => ({
  run: one(runs, { fields: [testExecutions.runId], references: [runs.id] }),
  attachments: many(testAttachments),
}));

export const testAttachmentsRelations = relations(testAttachments, ({ one }) => ({
  execution: one(testExecutions, {
    fields: [testAttachments.executionId],
    references: [testExecutions.id],
  }),
}));

export const specSourcesRelations = relations(specSources, ({ one }) => ({
  run: one(runs, { fields: [specSources.runId], references: [runs.id] }),
}));

export type Run = typeof runs.$inferSelect;
export type TestExecution = typeof testExecutions.$inferSelect;
export type TestAttachment = typeof testAttachments.$inferSelect;
export type SpecSource = typeof specSources.$inferSelect;
