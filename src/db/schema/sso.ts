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

// Per-org enterprise SSO via OIDC (Okta first, but provider-agnostic — everything
// is discovered from the issuer's /.well-known/openid-configuration, so there are no
// Okta-specific endpoints anywhere). One connection per org (v1). A Pro-only feature:
// the gate is re-checked on every login, not just at config time (services/sso-login.ts).

export const orgSsoConnections = pgTable('org_sso_connections', {
  id: uuid('id').primaryKey().defaultRandom(),
  // One connection per org (v1) — unique, cascade so deleting the org clears it.
  orgId: uuid('org_id')
    .notNull()
    .unique()
    .references(() => orgs.id, { onDelete: 'cascade' }),
  // Display label only ('okta' | 'azure' | 'auth0' | 'oidc' …) — drives the settings
  // UI icon/name. NEVER branched on in code: behaviour comes from discovery, not this.
  provider: text('provider').notNull().default('oidc'),
  // The OIDC issuer URL the admin pastes (e.g. https://acme.okta.com). We append
  // /.well-known/openid-configuration to discover the real endpoints at runtime.
  issuerUrl: text('issuer_url').notNull(),
  clientId: text('client_id').notNull(),
  // The OIDC client secret, AES-256-GCM-encrypted at rest (lib/crypto encryptSecret,
  // keyed by SECRET_ENCRYPTION_KEY — same as the Slack bot token). Never serialized back.
  clientSecretEnc: text('client_secret_enc').notNull(),
  // JIT (just-in-time) provisioning: on first SSO login, auto-create the user and add
  // them to this org. Off = only users who already exist AND are already members may
  // sign in via SSO (they must be invited the normal way first).
  jitProvisioning: boolean('jit_provisioning').notNull().default(true),
  // Enforcement: when true, users whose email is on a verified domain of this connection
  // MUST sign in via SSO — password login, social login, and password signup are blocked
  // for them. Only takes effect while the connection is active + a domain is verified, so
  // disabling SSO is a fail-safe that restores password login.
  enforced: boolean('enforced').notNull().default(false),
  // The role a JIT-provisioned member receives ('admin' | 'member').
  defaultRole: text('default_role').$type<'admin' | 'member'>().notNull().default('member'),
  // 'active' | 'disabled' — disabled keeps the config but inerts the login flow.
  status: text('status').$type<'active' | 'disabled'>().notNull().default('active'),
  createdByUserId: uuid('created_by_user_id').references(() => users.id, {
    onDelete: 'set null',
  }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// Email domains that route to a connection. A login's email domain must match a
// **verified** domain here — this is the trust anchor for SSO (NOT the IdP's
// `email_verified` claim, which providers like Azure AD omit). Domain is globally
// unique so two orgs can't both claim the same one; public domains are blocked on add.
export const orgSsoDomains = pgTable(
  'org_sso_domains',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => orgSsoConnections.id, { onDelete: 'cascade' }),
    orgId: uuid('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull().unique(), // stored lowercased
    // Null until DNS-TXT ownership is proven; unverified domains never route a login.
    verifiedAt: timestamp('verified_at'),
    // The value the admin must publish as a TXT record to prove ownership.
    verificationToken: text('verification_token').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ connectionIdx: index().on(t.connectionId) }),
);

// Links an IdP subject (the OIDC `sub`) to a Nijam user, scoped to the connection.
// Scoped (not a global provider+sub like oauth_accounts) so two customers' IdPs can
// never collide. The lookup key on every SSO login.
export const ssoIdentities = pgTable(
  'sso_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => orgSsoConnections.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    sub: text('sub').notNull(),
    // The (provider-asserted) email this identity carried at link time — informational.
    email: text('email').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    identityUnique: unique().on(t.connectionId, t.sub),
    userIdx: index().on(t.userId),
  }),
);

export const orgSsoConnectionsRelations = relations(
  orgSsoConnections,
  ({ one, many }) => ({
    org: one(orgs, { fields: [orgSsoConnections.orgId], references: [orgs.id] }),
    domains: many(orgSsoDomains),
    identities: many(ssoIdentities),
  }),
);

export const orgSsoDomainsRelations = relations(orgSsoDomains, ({ one }) => ({
  connection: one(orgSsoConnections, {
    fields: [orgSsoDomains.connectionId],
    references: [orgSsoConnections.id],
  }),
  org: one(orgs, { fields: [orgSsoDomains.orgId], references: [orgs.id] }),
}));

export const ssoIdentitiesRelations = relations(ssoIdentities, ({ one }) => ({
  connection: one(orgSsoConnections, {
    fields: [ssoIdentities.connectionId],
    references: [orgSsoConnections.id],
  }),
  user: one(users, { fields: [ssoIdentities.userId], references: [users.id] }),
}));

export type OrgSsoConnection = typeof orgSsoConnections.$inferSelect;
export type OrgSsoDomain = typeof orgSsoDomains.$inferSelect;
export type SsoIdentity = typeof ssoIdentities.$inferSelect;
