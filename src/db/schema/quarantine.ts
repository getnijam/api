import { pgTable, text, timestamp, uuid, unique, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { projects } from './projects.js';
import { users } from './auth.js';

/**
 * Tests whose failures no longer block a merge (see plans/QUARANTINE_PLAN.md).
 *
 * A quarantined test still RUNS and still records executions; only its effect on the
 * run's blocking status changes. That is deliberate: a test that stops running can never
 * prove it is healthy again, and it is what powers the "passed N runs since quarantine,
 * remove it?" prompt that keeps this a ledger rather than a `test.skip()` graveyard.
 *
 * `file` and `title` are denormalized off the execution that was quarantined. They are
 * not the key, they exist because `testId` is opaque for Playwright (a hash over the
 * file path and title path, unreadable to a human) and because a rename changes the id
 * on every framework, so the UI needs something to show and something to detect a stale
 * entry with ("no run has matched this in N days").
 */
export const quarantinedTests = pgTable(
  'quarantined_tests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    // Whatever the reporter sends as the stitch key: Playwright's `test.id` hash, the
    // pytest nodeid. Matched against `test_executions.test_id`.
    testId: text('test_id').notNull(),
    file: text('file'),
    title: text('title'),
    // Free-text note from whoever quarantined it ("flaky on CI, tracked in ENG-412").
    reason: text('reason'),
    // Null once the user is deleted; the entry outlives them.
    quarantinedByUserId: uuid('quarantined_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index().on(t.projectId),
    projectTestUnique: unique().on(t.projectId, t.testId),
  }),
);

export const quarantinedTestsRelations = relations(quarantinedTests, ({ one }) => ({
  project: one(projects, {
    fields: [quarantinedTests.projectId],
    references: [projects.id],
  }),
}));

export type QuarantinedTest = typeof quarantinedTests.$inferSelect;
