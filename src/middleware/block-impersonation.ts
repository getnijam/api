import { createMiddleware } from 'hono/factory';
import { apiError } from '../lib/errors.js';
import type { AppEnv } from '../lib/types.js';

/**
 * Refuse the request when the caller is an internal user impersonating someone.
 * Compose it AFTER `requireAuth`, which is what sets `c.var.session`.
 *
 * Impersonation exists to reproduce bugs, not to act on a customer's behalf. This
 * guard is applied to everything that is irreversible, identity-changing, or mints a
 * credential: password / email / 2FA / avatar changes, account and org deletion,
 * member and invitation changes, secret-key creation and deletion, billing, and the
 * BYOC / SSO / domain configuration. Reads and ordinary product writes are untouched,
 * so the impersonated experience is still the real one.
 */
export const blockImpersonation = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get('session').impersonatedBy) {
    return c.json(apiError('IMPERSONATION_FORBIDDEN'), 403);
  }
  await next();
});
