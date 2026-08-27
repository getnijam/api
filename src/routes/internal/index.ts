import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerStartImpersonation } from './start-impersonation.js';
import { registerStopImpersonation } from './stop-impersonation.js';

/**
 * Internal (Nijam staff) tooling. Gated by `users.is_internal`, a flag with no API and
 * no script behind it, flipped by hand against the control DB.
 */
export function registerInternalRoutes(app: OpenAPIHono<AppEnv>): void {
  registerStartImpersonation(app);
  registerStopImpersonation(app);
}
