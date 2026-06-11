import { createMiddleware } from 'hono/factory';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { secretKeys } from '../db/schema/index.js';
import { hashToken } from '../lib/crypto.js';
import { apiError } from '../lib/errors.js';
import type { AppEnv } from '../lib/types.js';
import { markKeyUsed } from '../services/secret-keys.js';
import { requireAuth } from './require-auth.js';

/**
 * Authenticates a read request as either a dashboard session (cookie) or a
 * secret key (`Authorization: Bearer nij_sk_…`). A Bearer header wins when
 * present — integrations (the MCP server, scripts) send it, browsers never do.
 * Sets `secretKey` on the key path, `user`/`session` on the cookie path; the
 * per-resource scoping lives in each handler via `findProjectForAccessor` /
 * `accessorAllowsProject` (services/read-access.ts), keeping the same
 * anti-enumeration 404s as the session-only routes.
 */
export const requireReadAccess = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('Authorization');
  if (!header) return requireAuth(c, next);

  const raw = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (!raw) {
    return c.json(apiError('UNAUTHORIZED'), 401);
  }

  const key = await db.query.secretKeys.findFirst({
    where: eq(secretKeys.tokenHash, hashToken(raw)),
  });
  if (!key) {
    return c.json(apiError('UNAUTHORIZED'), 401);
  }
  // Kinds are strictly separated: an ingestion key (the one sitting in CI
  // config, the likeliest to leak) can never read data.
  if (key.kind !== 'read') {
    return c.json(apiError('READ_KEY_REQUIRED'), 401);
  }

  c.set('secretKey', key);
  markKeyUsed(key.id); // best-effort, throttled last_used_at stamp
  await next();
});
