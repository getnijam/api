import { pgTable, text, boolean, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { projects } from './projects.js';
import { users } from './auth.js';

// One GitHub App installation per org. We store only the installation id + the
// account it's installed on — there is NO secret here: short-lived installation
// access tokens are minted on demand from the app private key (services/github-app.ts)
// and never persisted. Health (status/lastError) mirrors the Slack integration.
export const githubInstallations = pgTable(
  'github_installations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .unique()
      .references(() => orgs.id, { onDelete: 'cascade' }),

    // GitHub App installation identity.
    installationId: text('installation_id').notNull(),
    accountLogin: text('account_login').notNull(), // org/user the app is installed on
    accountType: text('account_type')
      .$type<'Organization' | 'User'>()
      .notNull()
      .default('Organization'),

    // Who ran the install. Nulls out if that user is deleted (the connection persists).
    authedByUserId: uuid('authed_by_user_id').references(() => users.id, { onDelete: 'set null' }),

    // Behaviour toggles (org default; per-project overrides in projectGithubSettings).
    postChecks: boolean('post_checks').notNull().default(true),
    postComments: boolean('post_comments').notNull().default(true),

    // Health: flips to 'error' (+ lastError) when a GitHub API call fails, powering
    // the card's "Reconnect" state. Reset to 'connected' on a successful (re)connect.
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),

    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Per-project override of the org's GitHub posting. Absent row = inherit (post on
// every branch). `enabled=false` = muted (no checks/comments for this project).
export const projectGithubSettings = pgTable(
  'project_github_settings',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    enabled: boolean('enabled').notNull().default(true),
    // Branch allow-list: post only when a run's branch is in this list (exact match).
    // Empty = every branch (no filtering).
    branches: text('branches').array().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

export const githubInstallationsRelations = relations(githubInstallations, ({ one }) => ({
  org: one(orgs, { fields: [githubInstallations.orgId], references: [orgs.id] }),
  authedBy: one(users, { fields: [githubInstallations.authedByUserId], references: [users.id] }),
}));

export const projectGithubSettingsRelations = relations(projectGithubSettings, ({ one }) => ({
  project: one(projects, { fields: [projectGithubSettings.projectId], references: [projects.id] }),
}));

export type GithubInstallation = typeof githubInstallations.$inferSelect;
export type ProjectGithubSetting = typeof projectGithubSettings.$inferSelect;
