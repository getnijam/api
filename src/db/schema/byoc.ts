import { pgTable, text, timestamp, uuid, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';

// Bring Your Own Cloud: a paying org may store its testing operations (projects,
// runs, artifacts) in its own Postgres + object storage. One row per org. The DB
// and storage subsystems are configured independently: either can be enabled while
// the other falls back to the managed default. This row lives in the CONTROL DB
// (never the tenant DB): it holds the DSN we route with, so it must bootstrap
// routing, not sit behind it. See plans/BYOC_PLAN.md.
//
// Secrets (`db_dsn_encrypted`, `storage_credentials_encrypted`) are AES-256-GCM at
// rest via lib/crypto encryptSecret; response serializers NEVER return them (mirrors
// the Slack bot-token rule).
export const orgByocConfigs = pgTable('org_byoc_configs', {
  id: uuid('id').primaryKey().defaultRandom(),
  orgId: uuid('org_id')
    .notNull()
    .unique()
    .references(() => orgs.id, { onDelete: 'cascade' }),

  // --- Bring-your-own database (Postgres) ---
  dbEnabled: boolean('db_enabled').notNull().default(false),
  dbDsnEncrypted: text('db_dsn_encrypted'),
  // Redacted DSN (password stripped) for display in the connected-state UI; never the secret.
  dbDsnSummary: text('db_dsn_summary'),
  // Last tenant migration applied to their DB; drives idempotent re-migration.
  dbSchemaVersion: text('db_schema_version'),
  dbStatus: text('db_status').$type<'pending' | 'active' | 'error'>(),
  dbLastCheckedAt: timestamp('db_last_checked_at'),
  dbLastError: text('db_last_error'),

  // --- Bring-your-own object storage ---
  storageEnabled: boolean('storage_enabled').notNull().default(false),
  storageProvider: text('storage_provider').$type<'s3' | 'gcs' | 'azure'>(),
  storageBucket: text('storage_bucket'), // bucket (s3/gcs) or container (azure)
  storageRegion: text('storage_region'), // s3
  storageEndpoint: text('storage_endpoint'), // optional s3-compatible endpoint
  storagePrefix: text('storage_prefix'), // optional key prefix
  storageCredentialsEncrypted: text('storage_credentials_encrypted'), // provider JSON, encrypted
  storageStatus: text('storage_status').$type<'pending' | 'active' | 'error'>(),
  storageLastError: text('storage_last_error'),

  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const orgByocConfigsRelations = relations(orgByocConfigs, ({ one }) => ({
  org: one(orgs, { fields: [orgByocConfigs.orgId], references: [orgs.id] }),
}));

export type OrgByocConfig = typeof orgByocConfigs.$inferSelect;
