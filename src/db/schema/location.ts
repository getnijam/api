import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';

// id -> org maps. A flat route such as /v1/runs/{id} carries no org in its path, so
// resolveOrgFor{Project,Run} look the owner up here before any access check. The rows
// are written on create and deleted on delete and hold NO test data.
//
// They date from bring-your-own-cloud, when an org's projects and runs could live in a
// separate database, which is why project_id/run_id are PLAIN uuids (no FK). Only
// org_id is a real FK, so deleting an org cascades its rows away.

export const projectLocations = pgTable('project_locations', {
  projectId: uuid('project_id').primaryKey(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => orgs.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const runLocations = pgTable(
  'run_locations',
  {
    runId: uuid('run_id').primaryKey(),
    // Denormalized so cleanup on project delete is a single indexed delete, and
    // routing is one hop (no project_locations join).
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ projectIdx: index().on(t.projectId) }),
);

// Ownership index for GitHub App installations. The setup callback must refuse to link
// an installation id already claimed by ANOTHER org (anti cross-org hijack). That is a
// GLOBAL check with no org anchor, and this map answers it. One row per connected
// installation, written on connect and removed on disconnect.
export const githubInstallationOwners = pgTable('github_installation_owners', {
  // GitHub's numeric installation id (stored as text, as elsewhere), globally unique.
  installationId: text('installation_id').primaryKey(),
  orgId: uuid('org_id')
    .notNull()
    .references(() => orgs.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const projectLocationsRelations = relations(projectLocations, ({ one }) => ({
  org: one(orgs, { fields: [projectLocations.orgId], references: [orgs.id] }),
}));

export const runLocationsRelations = relations(runLocations, ({ one }) => ({
  org: one(orgs, { fields: [runLocations.orgId], references: [orgs.id] }),
}));

export type ProjectLocation = typeof projectLocations.$inferSelect;
export type RunLocation = typeof runLocations.$inferSelect;
export type GithubInstallationOwner = typeof githubInstallationOwners.$inferSelect;
