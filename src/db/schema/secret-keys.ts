import { pgTable, text, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { projects } from './projects.js';
import { users } from './auth.js';

// Ingest credentials: a CI pipeline authenticates uploads (runs/results/traces)
// with `Authorization: Bearer <token>`. The raw token is shown once at creation;
// only its sha256 hash is stored (mirrors sessions / org-invitation tokens).
export const secretKeys = pgTable(
  'secret_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    // null = org-scoped, OR a project-scoped key whose project was deleted
    // (scope still reads 'project' so the UI shows "Project removed").
    projectId: uuid('project_id').references(() => projects.id, { onDelete: 'set null' }),
    scope: text('scope').notNull(), // 'org' | 'project'
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    prefix: text('prefix').notNull(), // e.g. 'nij_sk_' — shown before the dots
    last4: text('last4').notNull(), // shown after the dots
    createdByUserId: uuid('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index().on(t.orgId),
    projectIdx: index().on(t.projectId),
  }),
);

export const secretKeysRelations = relations(secretKeys, ({ one }) => ({
  org: one(orgs, { fields: [secretKeys.orgId], references: [orgs.id] }),
  project: one(projects, { fields: [secretKeys.projectId], references: [projects.id] }),
  createdBy: one(users, { fields: [secretKeys.createdByUserId], references: [users.id] }),
}));

export type SecretKey = typeof secretKeys.$inferSelect;
