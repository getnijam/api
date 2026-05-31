import { pgTable, text, timestamp, uuid, index, unique } from 'drizzle-orm/pg-core';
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
    // No roles: every member of an org has every permission. (Phase 4)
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
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    acceptedAt: timestamp('accepted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index().on(t.orgId),
    orgEmailIdx: index().on(t.orgId, t.email),
  }),
);

// Lazy `() =>` references + relations callbacks keep the orgs↔projects import
// cycle safe (Drizzle resolves them after both modules load).
export const orgsRelations = relations(orgs, ({ many }) => ({
  members: many(orgMembers),
  projects: many(projects),
  invitations: many(orgInvitations),
}));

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
