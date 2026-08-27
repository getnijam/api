import {
  pgTable,
  boolean,
  text,
  timestamp,
  uuid,
  index,
  unique,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { projects } from './projects.js';

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  // Nullable: OAuth-only users (Google/GitHub sign-in) have no password until they
  // set one via the password-reset flow. Email is the identity key, not the password.
  passwordHash: text('password_hash'),
  name: text('name'),
  emailVerifiedAt: timestamp('email_verified_at'),
  // Display picture lives in R2; the row holds the object key + content type for serving.
  avatarObjectKey: text('avatar_object_key'),
  avatarContentType: text('avatar_content_type'),
  avatarUpdatedAt: timestamp('avatar_updated_at'),
  // Set when the user finishes TOTP 2FA setup; null = 2FA off. Drives the login
  // challenge and the public `twoFactorEnabled` flag. The secret + backup codes live
  // in their own tables below (never serialized alongside the user).
  totpEnabledAt: timestamp('totp_enabled_at'),
  // The org the user most recently opened, drives the post-login landing redirect
  // (straight to this org instead of the picker). Null until they open one. Kept
  // FK-less on purpose (an `orgs` import here breaks Drizzle's relation inference via
  // a cycle): a stale value after the org is deleted or membership is lost is handled
  // gracefully, the org layout's beforeLoad bounces non-members back to /orgs.
  lastOrgId: uuid('last_org_id'),
  // Nijam staff flag: grants access to /v1/internal/* (impersonation). Orthogonal to
  // `org_members.role`, which is per-org. There is deliberately NO API and no script
  // that sets this, it is flipped by hand against the control DB, so the highest bar
  // available (direct DB access) is the only way to hand out the power.
  isInternal: boolean('is_internal').notNull().default(false),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    // Set ONLY on an impersonation session: the internal user driving it. `userId`
    // stays the impersonated (target) user, so `requireAuth` and every route behind it
    // are unaffected, `c.var.user` is genuinely the target. This column is what "stop
    // impersonating" returns to, and what `blockImpersonation` reads. Kept relation-less
    // on purpose: a second `users` relation from `sessions` would make Drizzle's
    // existing `sessions.user` relation ambiguous, and nothing traverses this one.
    impersonatedBy: uuid('impersonated_by').references(() => users.id, {
      onDelete: 'cascade',
    }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ tokenIdx: index().on(t.tokenHash) }),
);

// Append-only audit trail of impersonation. Deliberately outlives the session it
// minted (structured logs rotate and are PII-scrubbed, this does not), and is never
// deleted by the app. No `relations()`: both FKs point at `users`, which would make
// the existing user relations ambiguous, and this table is only ever queried directly.
export const impersonationEvents = pgTable(
  'impersonation_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    targetUserId: uuid('target_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // The session this event minted. Nulled by the session's own delete, so a row with
    // a session id and no `endedAt` is a session that is still live.
    sessionId: uuid('session_id').references(() => sessions.id, {
      onDelete: 'set null',
    }),
    reason: text('reason'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    endedAt: timestamp('ended_at'),
  },
  (t) => ({
    actorIdx: index().on(t.actorUserId),
    targetIdx: index().on(t.targetUserId),
  }),
);

export const emailVerificationTokens = pgTable('email_verification_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// Linked social logins (Google / GitHub). Multiple per user; users are matched to
// existing accounts by VERIFIED email at link time, so a user can sign in with any
// of their linked providers and/or email+password, all resolve to one user row.
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<'google' | 'github'>().notNull(),
    // The provider's stable user id (Google `sub`, GitHub numeric id as text).
    providerUserId: text('provider_user_id').notNull(),
    // The (provider-verified) email this identity carried when linked, informational.
    email: text('email').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({
    // One identity per provider account; the lookup key on every OAuth login.
    providerIdentityUnique: unique().on(t.provider, t.providerUserId),
    userIdx: index().on(t.userId),
  }),
);

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at').notNull(),
  usedAt: timestamp('used_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// The TOTP shared secret for a user's authenticator app. One row per user; created on
// setup (confirmedAt null = pending, not yet enabled), set when the first code verifies.
// `secret` is the base32 secret stored AES-256-GCM-encrypted (lib/crypto encryptSecret).
export const userTotpSecrets = pgTable('user_totp_secrets', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  secret: text('secret').notNull(),
  confirmedAt: timestamp('confirmed_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

// One-time recovery codes shown once at 2FA enablement. We store only the sha256 hash;
// `usedAt` is stamped when a code is consumed (each code works exactly once).
export const userTotpBackupCodes = pgTable(
  'user_totp_backup_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ userIdx: index().on(t.userId) }),
);

// The interim "password OK, awaiting 2FA code" state for login. Like a session, the raw
// token lives only in the response body; we persist its sha256 hash. Short-lived.
export const twoFactorChallenges = pgTable(
  'two_factor_challenges',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => ({ tokenIdx: index().on(t.tokenHash) }),
);

// Relations, required so `db.query.sessions.findFirst({ with: { user: true } })` works.
export const usersRelations = relations(users, ({ many, one }) => ({
  sessions: many(sessions),
  emailVerificationTokens: many(emailVerificationTokens),
  passwordResetTokens: many(passwordResetTokens),
  oauthAccounts: many(oauthAccounts),
  projects: many(projects),
  totpSecret: one(userTotpSecrets),
  totpBackupCodes: many(userTotpBackupCodes),
}));

export const userTotpSecretsRelations = relations(
  userTotpSecrets,
  ({ one }) => ({
    user: one(users, {
      fields: [userTotpSecrets.userId],
      references: [users.id],
    }),
  }),
);

export const userTotpBackupCodesRelations = relations(
  userTotpBackupCodes,
  ({ one }) => ({
    user: one(users, {
      fields: [userTotpBackupCodes.userId],
      references: [users.id],
    }),
  }),
);

export const twoFactorChallengesRelations = relations(
  twoFactorChallenges,
  ({ one }) => ({
    user: one(users, {
      fields: [twoFactorChallenges.userId],
      references: [users.id],
    }),
  }),
);

export const oauthAccountsRelations = relations(oauthAccounts, ({ one }) => ({
  user: one(users, { fields: [oauthAccounts.userId], references: [users.id] }),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, { fields: [sessions.userId], references: [users.id] }),
}));

export const emailVerificationTokensRelations = relations(
  emailVerificationTokens,
  ({ one }) => ({
    user: one(users, {
      fields: [emailVerificationTokens.userId],
      references: [users.id],
    }),
  }),
);

export const passwordResetTokensRelations = relations(
  passwordResetTokens,
  ({ one }) => ({
    user: one(users, {
      fields: [passwordResetTokens.userId],
      references: [users.id],
    }),
  }),
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type ImpersonationEvent = typeof impersonationEvents.$inferSelect;
export type OAuthAccount = typeof oauthAccounts.$inferSelect;
export type UserTotpSecret = typeof userTotpSecrets.$inferSelect;
export type TwoFactorChallenge = typeof twoFactorChallenges.$inferSelect;
