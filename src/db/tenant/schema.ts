import {
  pgTable,
  text,
  integer,
  boolean,
  timestamp,
  uuid,
  index,
  unique,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';

// TENANT schema (BYOC). This mirrors the 9 testing-operations tables from the control
// schema MINUS every cross-plane foreign key: the tenant DB has no orgs / users /
// secret_keys tables, so `org_id`, `authed_by_user_id`, etc. are PLAIN uuids here.
// Intra-tenant FKs (project -> runs -> executions -> attachments, project -> settings)
// are kept. Column names/types match the control schema EXACTLY so a row is identical
// in either DB.
//
// This module is used ONLY to generate the tenant migrations (drizzle.tenant.config.ts).
// The runtime tenant client reuses the CONTROL schema (identical column names), so it
// stays type-compatible with `Db`; see src/db/data-db.ts. Keep this in sync with the
// control schema whenever a data-plane table changes. See plans/BYOC_PLAN.md.

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(), // control-plane ref, plain uuid here
    name: text('name').notNull(),
    description: text('description'),
    icon: text('icon'),
    color: text('color'),
    testFramework: text('test_framework').$type<'playwright' | 'pytest' | 'vitest'>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

export const runs = pgTable(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('running'),
    hadFailure: boolean('had_failure').notNull().default(false),
    environment: text('environment'),

    groupKey: text('group_key'),
    shardTotal: integer('shard_total'),
    shardsReported: integer('shards_reported').array().notNull().default([]),

    plannedTotal: integer('planned_total'),
    plannedFiles: text('planned_files').array(),

    commitSha: text('commit_sha'),
    branch: text('branch'),
    prNumber: integer('pr_number'),
    repository: text('repository'),
    authorEmail: text('author_email'),
    authorName: text('author_name'),
    triggeredBy: text('triggered_by'),

    ciProvider: text('ci_provider'),
    ciRunId: text('ci_run_id'),
    ciRunUrl: text('ci_run_url'),
    ciRunAttempt: integer('ci_run_attempt'),
    partialRerun: boolean('partial_rerun').notNull().default(false),

    githubCheckRunId: text('github_check_run_id'),
    githubCommentId: text('github_comment_id'),
    gitlabNoteId: text('gitlab_note_id'),

    startedAt: timestamp('started_at').notNull(),
    finishedAt: timestamp('finished_at'),

    statTotal: integer('stat_total'),
    statPassed: integer('stat_passed'),
    statFailed: integer('stat_failed'),
    statSkipped: integer('stat_skipped'),
    statFlaky: integer('stat_flaky'),

    // Server-computed snapshot of how many failed tests were quarantined when this run
    // finalized. See plans/QUARANTINE_PLAN.md decision 3.
    quarantinedFailed: integer('quarantined_failed').notNull().default(0),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    startedAtIdx: index().on(t.startedAt),
    projectIdx: index().on(t.projectId),
    groupKeyUnique: unique().on(t.projectId, t.groupKey),
    ciRunIdx: index().on(t.projectId, t.ciRunId),
  }),
);

export const testExecutions = pgTable(
  'test_executions',
  {
    id: uuid('id').primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    testId: text('test_id').notNull(),
    title: text('title').notNull(),
    titlePath: text('title_path').array().notNull(),
    file: text('file').notNull(),
    projectName: text('project_name'),
    status: text('status').notNull(),
    durationMs: integer('duration_ms').notNull(),
    retry: integer('retry').notNull(),
    errorMessage: text('error_message'),
    shardIndex: integer('shard_index'),
    line: integer('line'),
    startedAt: timestamp('started_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    runIdx: index().on(t.runId),
    testIdIdx: index().on(t.testId),
  }),
);

export const testAttachments = pgTable(
  'test_attachments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    executionId: uuid('execution_id')
      .notNull()
      .references(() => testExecutions.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    objectKey: text('object_key').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    name: text('name'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ executionIdx: index().on(t.executionId) }),
);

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
  (t) => ({ runFileUnique: unique().on(t.runId, t.file) }),
);

export const slackIntegrations = pgTable(
  'slack_integrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().unique(), // control-plane ref, plain uuid here
    slackTeamId: text('slack_team_id').notNull(),
    slackTeamName: text('slack_team_name').notNull(),
    botTokenEncrypted: text('bot_token_encrypted').notNull(),
    botUserId: text('bot_user_id').notNull(),
    authedByUserId: uuid('authed_by_user_id'), // control-plane user ref, plain uuid, no FK
    defaultChannelId: text('default_channel_id'),
    defaultChannelName: text('default_channel_name'),
    triggerMode: text('trigger_mode')
      .$type<'every' | 'fail' | 'failflaky' | 'regression'>()
      .notNull()
      .default('failflaky'),
    detailLevel: text('detail_level').$type<'compact' | 'full'>().notNull().default('compact'),
    layout: text('layout').$type<'classic' | 'blockkit'>().notNull().default('blockkit'),
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),
    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

export const projectSlackSettings = pgTable(
  'project_slack_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    channelId: text('channel_id'),
    channelName: text('channel_name'),
    branches: text('branches').array().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

export const githubInstallations = pgTable(
  'github_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().unique(), // control-plane ref, plain uuid here
    installationId: text('installation_id').notNull(),
    accountLogin: text('account_login').notNull(),
    accountType: text('account_type')
      .$type<'Organization' | 'User'>()
      .notNull()
      .default('Organization'),
    authedByUserId: uuid('authed_by_user_id'), // control-plane user ref, plain uuid, no FK
    postChecks: boolean('post_checks').notNull().default(true),
    postComments: boolean('post_comments').notNull().default(true),
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),
    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

export const projectGithubSettings = pgTable(
  'project_github_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    branches: text('branches').array().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

export const gitlabConnections = pgTable(
  'gitlab_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull().unique(), // control-plane ref, plain uuid here
    gitlabUserId: text('gitlab_user_id').notNull(),
    gitlabUsername: text('gitlab_username').notNull(),
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted').notNull(),
    authedByUserId: uuid('authed_by_user_id'), // control-plane user ref, plain uuid, no FK
    postStatuses: boolean('post_statuses').notNull().default(true),
    postComments: boolean('post_comments').notNull().default(true),
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),
    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

export const projectGitlabSettings = pgTable(
  'project_gitlab_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    branches: text('branches').array().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

// Intra-tenant relations only (no org / user / secret_keys relations exist here).
export const projectsRelations = relations(projects, ({ many }) => ({
  runs: many(runs),
}));

export const runsRelations = relations(runs, ({ one, many }) => ({
  project: one(projects, { fields: [runs.projectId], references: [projects.id] }),
  executions: many(testExecutions),
}));

export const quarantinedTests = pgTable(
  'quarantined_tests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    testId: text('test_id').notNull(),
    file: text('file'),
    title: text('title'),
    reason: text('reason'),
    quarantinedByUserId: uuid('quarantined_by_user_id'), // control-plane ref, plain uuid here
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index().on(t.projectId),
    projectTestUnique: unique().on(t.projectId, t.testId),
  }),
);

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

export const projectSlackSettingsRelations = relations(projectSlackSettings, ({ one }) => ({
  project: one(projects, { fields: [projectSlackSettings.projectId], references: [projects.id] }),
}));

export const projectGithubSettingsRelations = relations(projectGithubSettings, ({ one }) => ({
  project: one(projects, { fields: [projectGithubSettings.projectId], references: [projects.id] }),
}));

export const quarantinedTestsRelations = relations(quarantinedTests, ({ one }) => ({
  project: one(projects, { fields: [quarantinedTests.projectId], references: [projects.id] }),
}));
