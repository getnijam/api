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
  // Billing (Polar, Merchant of Record). plan: 'free' | 'pro'.
  // billingStatus mirrors the Polar subscription: active | past_due | canceled | null.
  plan: text('plan').notNull().default('free'),
  polarCustomerId: text('polar_customer_id'),
  polarSubscriptionId: text('polar_subscription_id'),
  billingStatus: text('billing_status'),
  // Pro orgs: the current Polar subscription billing period, mirrored from the
  // subscription webhook. Drives the usage cycle/reset for Pro (so it follows the
  // invoice, not the org's creation anniversary). Null on Free / once revoked.
  billingCycleStart: timestamp('billing_cycle_start'),
  billingCycleEnd: timestamp('billing_cycle_end'),
  // The billing contact for this org's Polar customer: receives invoices/receipts and
  // prefills checkout. Defaults to the creator's email; an admin can change it. MUST be
  // distinct per org for a user who owns several orgs, Polar enforces one customer per
  // email within its organization, so `createBillingCheckout` auto-sub-addresses a
  // colliding address (`services/billing.ts` resolveBillingEmail). Nullable: legacy orgs
  // predate it (checkout then falls back to the acting admin's email).
  billingEmail: text('billing_email'),
  // Who created this org, used for the per-user org-creation cap (anti-abuse;
  // perms stay flat otherwise). Nullable: legacy orgs predate it, and the FK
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
    // 'admin' | 'member'. Admins manage users, billing, and org settings; members
    // are read-only for those. The org creator is seeded as admin (services/org.ts).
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

// Email domains an org owns, DNS-verified, used for self-serve auto-join: a user
// whose VERIFIED email is on a verified domain with `autoJoin` on can join the org as
// a member (via an invitation they accept, never a silent add). Standalone from SSO
// (`org_sso_domains`); domain is globally unique so a user is never eligible for two
// orgs. Public email providers are blocked on add. The whole feature is Pro-only.
export const orgDomains = pgTable(
  'org_domains',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull().unique(), // stored lowercased
    // Null until DNS-TXT ownership is proven; auto-join never applies to an unverified domain.
    verifiedAt: timestamp('verified_at'),
    // The value the admin must publish as a TXT record to prove ownership.
    verificationToken: text('verification_token').notNull(),
    // The admin's opt-in: only settable to true once the domain is verified.
    autoJoin: boolean('auto_join').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ orgIdx: index().on(t.orgId) }),
);

// Per-org, per-billing-month test-result usage. The local source of truth for
// the free cap + live usage UI; the Polar meter is what actually bills Pro orgs.
export const orgUsagePeriods = pgTable(
  'org_usage_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    // Count of test_executions rows ingested this period (retries/shards included).
    // Informational ("N tests reported"); billing/caps run off credit_units.
    testResults: integer('test_results').notNull().default(0),
    // Billable usage in *centicredits* (1 credit = 100): a Playwright test = 100,
    // a pytest/Vitest test = 1. Integer so the cap + overage math stays exact.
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
  domains: many(orgDomains),
  usagePeriods: many(orgUsagePeriods),
}));

export const orgDomainsRelations = relations(orgDomains, ({ one }) => ({
  org: one(orgs, { fields: [orgDomains.orgId], references: [orgs.id] }),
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
export type OrgDomain = typeof orgDomains.$inferSelect;
export type OrgUsagePeriod = typeof orgUsagePeriods.$inferSelect;
