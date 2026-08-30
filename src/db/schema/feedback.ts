import { pgTable, text, boolean, timestamp, uuid, jsonb, index } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { users } from './auth.js';

/** What the reporter says the note is about. Drives the Slack message's lead line. */
export type FeedbackKind = 'bug' | 'idea' | 'other';

/**
 * Where the reporter was standing when they hit the button. Captured client-side and
 * stored verbatim so a note is reproducible without asking a follow-up question. Kept
 * as jsonb rather than columns: it is read by a human in Slack, never queried.
 */
export interface FeedbackContext {
  /** Route pathname, no query string (which can carry filter state we don't need). */
  path?: string;
  /** Ids parsed off the route, when the page has them. */
  projectId?: string;
  runId?: string;
  viewport?: { width: number; height: number };
  theme?: string;
}

/**
 * Product feedback from inside the dashboard. Control-plane only: this is feedback
 * about Nijam, not a customer's test data, so it never routes through getDataDb and
 * has no tenant-schema twin.
 */
export const feedback = pgTable(
  'feedback',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The reporter. Deleting the account takes their feedback with it.
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The org they were looking at. Nulls out if that org is deleted, the note itself
    // still matters after the org is gone.
    orgId: uuid('org_id').references(() => orgs.id, { onDelete: 'set null' }),

    kind: text('kind').$type<FeedbackKind>().notNull(),
    message: text('message').notNull(),
    context: jsonb('context').$type<FeedbackContext>().notNull().default({}),

    // Managed-R2 key (`feedback/<id>.webp`). Null when the screenshot was declined,
    // failed to capture, or failed to upload; `screenshot_declined` separates the
    // deliberate opt-out from the two failures so a missing image is never ambiguous.
    screenshotKey: text('screenshot_key'),
    screenshotDeclined: boolean('screenshot_declined').notNull().default(false),

    userAgent: text('user_agent'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ userIdx: index().on(t.userId), createdIdx: index().on(t.createdAt) }),
);

export const feedbackRelations = relations(feedback, ({ one }) => ({
  user: one(users, { fields: [feedback.userId], references: [users.id] }),
  org: one(orgs, { fields: [feedback.orgId], references: [orgs.id] }),
}));

export type Feedback = typeof feedback.$inferSelect;
