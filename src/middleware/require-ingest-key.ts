import { createMiddleware } from 'hono/factory';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { secretKeys } from '../db/schema/index.js';
import { hashToken } from '../lib/crypto.js';
import { apiError } from '../lib/errors.js';
import type { AppEnv } from '../lib/types.js';
import { markKeyUsed } from '../services/secret-keys.js';

/**
 * Authenticates an ingest request via `Authorization: Bearer <secret key>`.
 * The raw token is hashed and matched against `secret_keys.token_hash`; on
 * success the key row is stored on the context. Authorization of the *specific*
 * project/run is done in each handler (see keyAllowsProject) so a foreign key
 * gets the resource's own 404, never a distinct error that leaks existence.
 */
export const requireIngestKey = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization');
  const raw = header?.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!raw) {
    return c.json(apiError('INGEST_UNAUTHORIZED'), 401);
  }

  const key = await db.query.secretKeys.findFirst({
    where: eq(secretKeys.tokenHash, hashToken(raw)),
  });
  if (!key) {
    return c.json(apiError('INGEST_UNAUTHORIZED'), 401);
  }
  // Kinds are strictly separated: a read key can never write.
  if (key.kind !== 'ingest') {
    return c.json(apiError('INGEST_KEY_REQUIRED'), 401);
  }

  c.set('secretKey', key);
  markKeyUsed(key.id); // best-effort, throttled last_used_at stamp
  await next();
});
