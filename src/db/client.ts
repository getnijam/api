import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema/index.js';
import { log } from '../lib/logger.js';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set');
}

// node-postgres talks to any Postgres: a container next to the API, a managed
// database, or Neon through its standard connection string. A pooled client supports
// the interactive transactions the auth flows rely on (verify-email, invitations).
export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

// An idle pooled connection can be dropped by the server (restarts, idle timeouts).
// node-postgres reports that as an 'error' event on the pool, and an unhandled one
// would crash the process. The pool replaces the connection on the next query.
pool.on('error', (err) => {
  log.warn({ event: 'db.pool.error', err }, 'idle database connection dropped');
});

export const db = drizzle(pool, { schema, casing: 'snake_case' });

export type Db = typeof db;
