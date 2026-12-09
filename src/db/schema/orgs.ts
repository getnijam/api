import {
  pgTable,
  text,
  timestamp,
  uuid,
  integer,
  boolean,
  index,
  unique,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { users } from './auth.js';
import { projects } from './projects.js';

export const orgs = pgTable('orgs', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  description: text('description'),
  website: text('website'),
  contactEmail: text('contact_email'),
  // Logo lives in R2; the row holds the object key + content type for serving.
  logoObjectKey: text('logo_object_key'),
  logoContentType: text('logo_content_type'),
  logoUpdatedAt: timestamp('logo_updated_at'),
  // Legacy: left from the paid plans. No longer read or written, and dropped in the
  // next migration (kept for one release so the old and new API can overlap on deploy).
  plan: text('plan').notNull().default('free'),
  polarCustomerId: text('polar_customer_id'),
  polarSubscriptionId: text('polar_subscription_id'),
  billingStatus: text('billing_status'),
  billingCycleStart: timestamp('billing_cycle_start'),
  billingCycleEnd: timestamp('billing_cycle_end'),
  billingEmail: text('billing_email'),
  // Who created this org, which is what `MAX_ORGS_PER_USER` counts. Nullable: legacy orgs predate it, and the FK
  // nulls out if the creator's user is deleted (the org itself persists).
  createdByUserId: uuid('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const orgMembers = pgTable(
  'org_members',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // 'admin' | 'member'. Admins manage users and org settings; members are read-only
    // for those. The org creator is seeded as admin (services/org.ts).
    role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index().on(t.orgId),
    userIdx: index().on(t.userId),
    uniqueMember: unique().on(t.orgId, t.userId),
  }),
);

// Pending email invitations to join an org. The raw token is emailed; only its
// sha256 hash is stored (mirrors email-verification / password-reset tokens).
export const orgInvitations = pgTable(
  'org_invitations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    email: text('email').notNull(), // stored lowercased
    tokenHash: text('token_hash').notNull().unique(),
    // The role the invitee will receive on acceptance ('admin' | 'member').
    role: text('role').$type<'admin' | 'member'>().notNull().default('member'),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    // Set when the invitee declines. Mutually exclusive with acceptedAt; the row is
    // kept (not deleted) so the inviter sees it was declined and can re-invite, which
    // clears this back to null and reissues the token (services/org-invite.ts).
    rejectedAt: timestamp('rejected_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index().on(t.orgId),
    orgEmailIdx: index().on(t.orgId, t.email),
  }),
);

// Legacy: DNS-verified email domains, from when single sign-on and join-by-domain were
// per-organization features. No longer read or written. Dropped in a later cleanup migration.
export const orgDomains = pgTable(
  'org_domains',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull().unique(), // stored lowercased
    verifiedAt: timestamp('verified_at'),
    verificationToken: text('verification_token').notNull(),
    autoJoin: boolean('auto_join').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Per-org, per-cycle test-result usage: what `MAX_TESTS_PER_MONTH` is checked against
// and what the Usage page shows.
export const orgUsagePeriods = pgTable(
  'org_usage_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    // Count of test_executions rows stored this cycle (retries and shards included).
    testResults: integer('test_results').notNull().default(0),
    // Legacy: left from metered billing. No longer read or written, dropped in the next migration.
    creditUnits: integer('credit_units').notNull().default(0),
    syncedToPolar: boolean('synced_to_polar').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => ({
    orgPeriodIdx: index().on(t.orgId, t.periodStart),
    uniqueOrgPeriod: unique().on(t.orgId, t.periodStart),
  }),
);

// Lazy `() =>` references + relations callbacks keep the orgs↔projects import
// cycle safe (Drizzle resolves them after both modules load).
export const orgsRelations = relations(orgs, ({ many }) => ({
  members: many(orgMembers),
  projects: many(projects),
  invitations: many(orgInvitations),
  usagePeriods: many(orgUsagePeriods),
}));

export const orgUsagePeriodsRelations = relations(
  orgUsagePeriods,
  ({ one }) => ({
    org: one(orgs, { fields: [orgUsagePeriods.orgId], references: [orgs.id] }),
  }),
);

export const orgMembersRelations = relations(orgMembers, ({ one }) => ({
  org: one(orgs, { fields: [orgMembers.orgId], references: [orgs.id] }),
  user: one(users, { fields: [orgMembers.userId], references: [users.id] }),
}));

export const orgInvitationsRelations = relations(orgInvitations, ({ one }) => ({
  org: one(orgs, { fields: [orgInvitations.orgId], references: [orgs.id] }),
  invitedBy: one(users, {
    fields: [orgInvitations.invitedByUserId],
    references: [users.id],
  }),
}));

export type Org = typeof orgs.$inferSelect;
export type OrgMember = typeof orgMembers.$inferSelect;
export type OrgInvitation = typeof orgInvitations.$inferSelect;
export type OrgUsagePeriod = typeof orgUsagePeriods.$inferSelect;
