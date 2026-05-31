import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerListSecretKeys } from './list-secret-keys.js';
import { registerCreateSecretKey } from './create-secret-key.js';
import { registerDeleteSecretKey } from './delete-secret-key.js';

/** Register every secret-key route on the app (all session-authed; org-scoped). */
export function registerSecretKeyRoutes(app: OpenAPIHono<AppEnv>): void {
  registerListSecretKeys(app);
  registerCreateSecretKey(app);
  registerDeleteSecretKey(app);
}
