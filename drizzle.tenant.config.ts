import { defineConfig } from 'drizzle-kit';

// Generates the BYOC TENANT migrations (src/db/tenant/schema.ts -> src/db/tenant/migrations),
// applied to a customer's own Postgres at BYOC setup by runTenantMigrations (src/db/tenant/migrate.ts).
// Separate from the control-DB config (drizzle.config.ts). `generate` diffs the schema against the
// migration snapshots and needs no DB connection; the url below is a placeholder for the config shape.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/tenant/schema.ts',
  out: './src/db/tenant/migrations',
  dbCredentials: {
    url: process.env.TENANT_DATABASE_URL ?? 'postgres://placeholder',
  },
  casing: 'snake_case',
});
