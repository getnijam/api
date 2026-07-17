import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../schema/index.js';
import type { Db } from '../client.js';

// Long-lived tenant connection pools, memoized by DSN so every org with BYO-DB reuses
// one pool across requests. The runtime client is built with the CONTROL schema (its
// column/table names are identical to the tenant schema), which keeps it assignable to
// `Db` so no handler needs a different type. The node-postgres driver is used (not Neon
// websocket) because a tenant DSN is arbitrary Postgres. See plans/BYOC_PLAN.md.
const pools = new Map<string, { pool: Pool; db: Db }>();

/**
 * A memoized drizzle client over the tenant Postgres at `dsn`. Reuses the pool for a
 * given DSN. The cast bridges node-postgres' `NodePgDatabase` to the Neon-typed `Db`:
 * both are drizzle PgDatabase clients over the same schema, so the query API is identical.
 */
export function getTenantDb(dsn: string): Db {
  const existing = pools.get(dsn);
  if (existing) return existing.db;
  const pool = new Pool({ connectionString: dsn });
  const db = drizzle(pool, { schema, casing: 'snake_case' }) as unknown as Db;
  pools.set(dsn, { pool, db });
  return db;
}

/**
 * Close and forget the pool for a DSN (e.g. after a customer rotates their DSN or
 * disables BYO-DB). Safe to call for an unknown DSN. In-flight queries on the old pool
 * are allowed to drain by `pool.end()`.
 */
export async function closeTenantPool(dsn: string): Promise<void> {
  const existing = pools.get(dsn);
  if (!existing) return;
  pools.delete(dsn);
  await existing.pool.end();
}
