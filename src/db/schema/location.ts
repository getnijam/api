import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';

// BYOC routing stubs (control DB only). Under BYOC a project's rich row and all its
// runs live in the org's tenant DB, so a bare project/run id carries no org anchor
// and we cannot know which tenant DB to open. These tiny id -> org maps solve that:
// they are written on create and deleted on delete, hold NO test data, and let
// resolveOrgFor{Project,Run} route any flat request. See plans/BYOC_PLAN.md.
//
// The referenced project/run rows live in the DATA DB (control for non-BYOC orgs, the
// tenant DB otherwise), so project_id/run_id are PLAIN uuids here (no cross-DB FK).
// Only org_id is a real FK, so deleting an org cascades its routing rows away.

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

// Control-side ownership index for GitHub App installations. The setup callback must
// refuse to link an installation id already claimed by ANOTHER org (anti cross-tenant
// hijack). That is a GLOBAL check with no org anchor, so once github_installations move
// to per-tenant DBs it cannot scan them; this control-side map answers it. One row per
// connected installation, written on connect and removed on disconnect.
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
