import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// The generated tenant DDL lives beside this file (src/db/tenant/migrations, copied to
// dist/db/tenant/migrations by the build). Resolve it relative to the compiled module so
// it works from both `tsx` (dev) and `dist` (prod).
const migrationsFolder = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

// The latest tenant migration tag, stored on org_byoc_configs.db_schema_version after a
// successful migrate. BUMP this whenever a new tenant migration is generated.
export const TENANT_SCHEMA_VERSION = '0002_test_quarantine';

/**
 * Test connectivity to a customer's Postgres (connect + trivial query), without touching
 * their schema. Used by the BYOC connection test and before enabling BYO-DB. Throws on
 * failure (unreachable host, bad credentials, etc.); always closes the throwaway pool.
 */
export async function testTenantConnection(dsn: string): Promise<void> {
  const pool = new Pool({ connectionString: dsn });
  try {
    await pool.query('select 1');
  } finally {
    await pool.end();
  }
}

/**
 * Apply the BYOC tenant schema to a customer's own Postgres. Idempotent: drizzle's
 * migrator tracks applied migrations in `__drizzle_migrations` and only runs the
 * pending ones, so it is safe to call on BYOC setup and again on connect when the
 * stored schema version lags. Uses a throwaway pool that is always closed.
 *
 * Throws on connection / DDL failure (missing privileges, unreachable host); the
 * caller surfaces that as a setup error.
 */
export async function runTenantMigrations(dsn: string): Promise<void> {
  const pool = new Pool({ connectionString: dsn });
  try {
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder });
  } finally {
    await pool.end();
  }
}
