import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import * as schema from './schema/index.js';

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is not set');
}

// neon-serverless (websocket Pool) is used over neon-http because the auth flow
// relies on interactive transactions (verify-email), which the http driver lacks.
// The driver uses Node 22's built-in global WebSocket.
export const pool = new Pool({ connectionString: process.env.DATABASE_URL });

export const db = drizzle(pool, { schema, casing: 'snake_case' });

export type Db = typeof db;
