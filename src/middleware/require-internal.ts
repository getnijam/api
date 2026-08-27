import { createMiddleware } from 'hono/factory';
import { apiError } from '../lib/errors.js';
import type { AppEnv } from '../lib/types.js';

/**
 * Gate a route to Nijam staff (`users.is_internal`). Compose it AFTER `requireAuth`,
 * which is what sets `c.var.user`.
 *
 * Returns **404, not 403**, on purpose: the same anti-enumeration posture the org read
 * routes use. A normal user poking at `/v1/internal/*` learns nothing about whether
 * these endpoints exist, let alone that an impersonation feature does.
 */
export const requireInternal = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.get('user').isInternal) {
    return c.json(apiError('NOT_FOUND'), 404);
  }
  await next();
});
