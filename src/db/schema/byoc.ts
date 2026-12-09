import { pgTable, text, timestamp, uuid, boolean } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import { orgs } from './orgs.js';

// Legacy: per-org database and storage settings from the removed bring-your-own-cloud
// feature. No longer read or written. An instance has one database and one object store,
// both from env. The table is dropped in a later cleanup migration.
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
