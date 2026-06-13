import { pgTable, text, timestamp, uuid, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { runs } from './runs.js';

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Projects belong to an org; access is via org membership (see services/org.ts).
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    repositoryUrl: text('repository_url'),
    defaultBranch: text('default_branch'),
    // Card glyph: short keys (e.g. 'layers' / 'emerald'); the frontend owns the
    // icon + gradient mapping. Nullable — older projects fall back to initials.
    icon: text('icon'),
    color: text('color'),
    // Which test framework reports into this project. Set once at creation and
    // immutable thereafter (omitted from UpdateProjectBody). Nullable, no default:
    // pre-existing projects stay null and are treated as 'playwright' everywhere.
    testFramework: text('test_framework').$type<'playwright' | 'pytest' | 'vitest'>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Cross-table references are inside lazy `() =>` thunks / relations callbacks,
// so the orgs/runs import cycle is safe (Drizzle resolves relations later).
export const projectsRelations = relations(projects, ({ one, many }) => ({
  org: one(orgs, { fields: [projects.orgId], references: [orgs.id] }),
  runs: many(runs),
}));

export type Project = typeof projects.$inferSelect;
