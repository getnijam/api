import { pgTable, text, boolean, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { projects } from './projects.js';
import { users } from './auth.js';

// One GitLab OAuth connection per org. Unlike GitHub (an App: the private key mints
// short-lived installation tokens, nothing is stored) this DOES hold reversible
// secrets, the access + refresh token pair, AES-256-GCM encrypted (lib/crypto.ts) and
// NEVER serialized to a client. GitLab rotates refresh tokens, so both blobs are
// rewritten together inside the refresh transaction (services/scm/gitlab/token.ts).
//
// Deliberately no `token_expires_at`: `timestamp` here is TZ-naive, so a JS Date
// written from one process TZ and read in another shifts by hours and a stale expiry
// fails silently. Refresh is driven by a 401 from GitLab instead, which needs no clock.
// See plans/GITLAB_PLAN.md decision #4.
export const gitlabConnections = pgTable(
  'gitlab_connections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .unique()
      .references(() => orgs.id, { onDelete: 'cascade' }),

    // The GitLab user whose consent we hold. Surfaced as "Connected as @x" because
    // the connection is a person: it dies with their account or their access.
    gitlabUserId: text('gitlab_user_id').notNull(),
    gitlabUsername: text('gitlab_username').notNull(),

    // AES-GCM blobs (`iv:tag:ciphertext`, base64). Decrypted server-side only.
    accessTokenEncrypted: text('access_token_encrypted').notNull(),
    refreshTokenEncrypted: text('refresh_token_encrypted').notNull(),

    // Who ran the connect. Nulls out if that user is deleted (the connection persists).
    authedByUserId: uuid('authed_by_user_id').references(() => users.id, { onDelete: 'set null' }),

    // Behaviour toggles (org default; per-project overrides in projectGitlabSettings).
    // postStatuses is the commit status, the GitLab analogue of GitHub's postChecks.
    postStatuses: boolean('post_statuses').notNull().default(true),
    postComments: boolean('post_comments').notNull().default(true),

    // Health: flips to 'error' (+ lastError) when a GitLab call fails or the consent
    // is revoked, powering the card's "Reconnect" state. Reset on a successful post.
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),

    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Per-project override of the org's GitLab posting, the exact shape of
// projectGithubSettings. Absent row = inherit (post on every branch).
// `enabled=false` = muted (no statuses/notes for this project).
export const projectGitlabSettings = pgTable(
  'project_gitlab_settings',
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

export const gitlabConnectionsRelations = relations(gitlabConnections, ({ one }) => ({
  org: one(orgs, { fields: [gitlabConnections.orgId], references: [orgs.id] }),
  authedBy: one(users, { fields: [gitlabConnections.authedByUserId], references: [users.id] }),
}));

export const projectGitlabSettingsRelations = relations(projectGitlabSettings, ({ one }) => ({
  project: one(projects, { fields: [projectGitlabSettings.projectId], references: [projects.id] }),
}));

export type GitlabConnection = typeof gitlabConnections.$inferSelect;
export type ProjectGitlabSetting = typeof projectGitlabSettings.$inferSelect;
