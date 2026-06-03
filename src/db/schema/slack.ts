import { pgTable, text, boolean, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { projects } from './projects.js';
import { users } from './auth.js';

// One Slack workspace connection per org. The bot token is the only reversible
// secret we store — it is AES-256-GCM encrypted at rest (lib/crypto.ts) and is
// NEVER serialized to a client (see services/slack-config.ts serializer).
export const slackIntegrations = pgTable(
  'slack_integrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .unique()
      .references(() => orgs.id, { onDelete: 'cascade' }),

    // Workspace identity (from oauth.v2.access).
    slackTeamId: text('slack_team_id').notNull(),
    slackTeamName: text('slack_team_name').notNull(),
    // AES-GCM blob (`iv:tag:ciphertext`, base64). Decrypted server-side only.
    botTokenEncrypted: text('bot_token_encrypted').notNull(),
    botUserId: text('bot_user_id').notNull(),
    // Who ran the install. Nulls out if that user is deleted (the connection persists).
    authedByUserId: uuid('authed_by_user_id').references(() => users.id, { onDelete: 'set null' }),

    // Routing default + behaviour. Per-project overrides live in projectSlackSettings.
    defaultChannelId: text('default_channel_id'),
    defaultChannelName: text('default_channel_name'),
    // 'every' | 'fail' | 'failflaky' | 'regression'
    triggerMode: text('trigger_mode').$type<'every' | 'fail' | 'failflaky' | 'regression'>().notNull().default('failflaky'),
    // 'compact' | 'full'
    detailLevel: text('detail_level').$type<'compact' | 'full'>().notNull().default('compact'),
    // 'classic' | 'blockkit' — the format actually posted (mirrors the UI preview toggle).
    layout: text('layout').$type<'classic' | 'blockkit'>().notNull().default('blockkit'),

    // Health: flips to 'error' (+ lastError) when a post/auth fails, powering the
    // card's "Reconnect" state. Reset to 'connected' on a successful (re)connect.
    status: text('status').$type<'connected' | 'error'>().notNull().default('connected'),
    lastError: text('last_error'),

    connectedAt: timestamp('connected_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Per-project override of the org's Slack routing. Absent row = inherit the org
// default channel and post normally. `enabled=false` = muted (no posts for this
// project). `channelId` null = inherit the org default channel.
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
    // Branch allow-list: post only when a run's branch is in this list (exact match
    // against the run's stored branch name). Empty = every branch (no filtering).
    branches: text('branches').array().notNull().default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

export const slackIntegrationsRelations = relations(slackIntegrations, ({ one }) => ({
  org: one(orgs, { fields: [slackIntegrations.orgId], references: [orgs.id] }),
  authedBy: one(users, { fields: [slackIntegrations.authedByUserId], references: [users.id] }),
}));

export const projectSlackSettingsRelations = relations(projectSlackSettings, ({ one }) => ({
  project: one(projects, { fields: [projectSlackSettings.projectId], references: [projects.id] }),
}));

export type SlackIntegration = typeof slackIntegrations.$inferSelect;
export type ProjectSlackSetting = typeof projectSlackSettings.$inferSelect;
