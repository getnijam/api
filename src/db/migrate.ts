import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PoolClient } from 'pg';
import { readMigrationFiles, type MigrationMeta } from 'drizzle-orm/migrator';
import { pool } from './client.js';
import { envString } from '../lib/env.js';
import { log } from '../lib/logger.js';

// Sits next to this file in both layouts: `src/db/migrations` under tsx, and
// `dist/db/migrations` in a build (`npm run build` copies the SQL and the journal).
const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

// Any constant works: it only has to be the same in every API process on this database.
const MIGRATION_LOCK_ID = 6_142_077;

// Where drizzle records applied migrations. `drizzle-kit migrate` uses the same table.
const MIGRATIONS_TABLE = 'drizzle.__drizzle_migrations';

/**
 * Whether this process applies migrations before serving. On in production (the
 * published image and `npm start`), so upgrading is "pull and restart". Off under
 * `npm run dev`, where migrations stay a deliberate `npm run db:migrate`.
 * `MIGRATE_ON_BOOT=true|false` overrides either default.
 */
export function shouldMigrateOnBoot(): boolean {
  const override = envString('MIGRATE_ON_BOOT');
  if (override === 'true') return true;
  if (override === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

/**
 * Run the migrations this database has not seen yet, on a connection that is already
 * inside a transaction, and return how many ran. The bookkeeping is drizzle's own (one
 * row per applied migration, `created_at` holding the migration's timestamp from the
 * journal; a migration is pending when it is newer than the newest row), so
 * `drizzle-kit migrate` and this function recognise each other's work.
 */
async function applyPending(client: PoolClient, migrations: MigrationMeta[]): Promise<number> {
  await client.query('create schema if not exists drizzle');
  await client.query(
    `create table if not exists ${MIGRATIONS_TABLE} (id serial primary key, hash text not null, created_at bigint)`,
  );
  const newest = await client.query<{ created_at: string }>(
    `select created_at from ${MIGRATIONS_TABLE} order by created_at desc limit 1`,
  );
  const newestApplied = newest.rows[0] ? Number(newest.rows[0].created_at) : null;
  const pending = migrations.filter((m) => newestApplied === null || newestApplied < m.folderMillis);
  for (const migration of pending) {
    for (const statement of migration.sql) await client.query(statement);
    await client.query(`insert into ${MIGRATIONS_TABLE} ("hash", "created_at") values ($1, $2)`, [
      migration.hash,
      migration.folderMillis,
    ]);
  }
  return pending.length;
}

/**
 * Apply every pending migration in one transaction, under an advisory lock so
 * concurrent boots take turns instead of racing.
 *
 * The lock is transaction-scoped on purpose. A session-level lock breaks behind a
 * transaction-mode connection pooler (PgBouncer, Neon's pooled address, Supabase's):
 * lock and unlock can land on different server connections, the lock stays held, and
 * the next boot waits for it. Inside one transaction every statement runs on the same
 * connection, and commit or rollback releases the lock. That is also why the loop is
 * written out in `applyPending` instead of calling drizzle's `migrate()`, which opens
 * its own transaction and offers no place to take the lock inside it.
 */
export async function runMigrations(): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    const applied = await applyPending(client, migrations);
    await client.query('commit');
    log.info({ event: 'db.migrate.done', applied }, 'database migrations are up to date');
  } catch (err) {
    // Nothing from a failed run is kept. The rollback itself failing changes nothing
    // (the server drops the transaction with the connection), so the first error wins.
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
