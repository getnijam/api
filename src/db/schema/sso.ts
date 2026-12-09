import {
  pgTable,
  text,
  timestamp,
  uuid,
  boolean,
  index,
  unique,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';
import { users } from './auth.js';

// Single sign-on is instance configuration (`SSO_*` env, see lib/sso.ts): one OIDC
// provider for everyone, chosen by the operator. Everything is discovered from the
// issuer's /.well-known/openid-configuration, so there are no provider-specific
// endpoints anywhere.

// Legacy: per-org connections from when single sign-on was a per-organization setting.
// No longer read or written. The table is dropped in a later cleanup migration.
export const orgSsoConnections = pgTable('org_sso_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id')
    .notNull()
    .unique()
    .references(() => orgs.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull().default('oidc'),
  issuerUrl: text('issuer_url').notNull(),
  clientId: text('client_id').notNull(),
  clientSecretEnc: text('client_secret_enc').notNull(),
  enforced: boolean('enforced').notNull().default(false),
  status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// Links a provider subject (the OIDC `sub`) to a Nijam user. Keyed by the issuer, so
// a link belongs to the provider itself and survives any change to how it is configured.
// The lookup key on every single sign-on.
export const ssoIdentities = pgTable(
  'sso_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The OIDC issuer URL without trailing slashes (lib/sso.ts normalizeIssuer).
    issuer: text('issuer').notNull(),
    // Legacy: the per-org connection this link was first made through. No longer read or
    // written, dropped in a later cleanup migration together with org_sso_connections.
    connectionId: uuid('connection_id'),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sub: text('sub').notNull(),
    // The (provider-asserted) email this identity carried at link time, informational.
    email: text('email').notNull(),
    // The org this person was last auto-joined to (`SSO_AUTO_JOIN_ORG_ID`). Auto-join
    // happens once per person and org: a member an admin removes stays removed, and
    // pointing the variable at another org adds everyone to the new one, once.
    autoJoinedOrgId: uuid('auto_joined_org_id').references(() => orgs.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    identityUnique: unique().on(t.issuer, t.sub),
    userIdx: index().on(t.userId),
  }),
);

export const orgSsoConnectionsRelations = relations(orgSsoConnections, ({ one }) => ({
  org: one(orgs, { fields: [orgSsoConnections.orgId], references: [orgs.id] }),
}));

export const ssoIdentitiesRelations = relations(ssoIdentities, ({ one }) => ({
  user: one(users, { fields: [ssoIdentities.userId], references: [users.id] }),
}));

export type SsoIdentity = typeof ssoIdentities.$inferSelect;
