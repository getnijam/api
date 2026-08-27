import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { stopImpersonation } from '../../services/impersonation.js';
import type { AppEnv } from '../../lib/types.js';
import { UserResponse } from '../auth/schemas.js';

const stopImpersonationRoute = createRoute({
  method: 'post',
  path: '/v1/internal/impersonate/stop',
  operationId: 'stopImpersonation',
  tags: ['internal'],
  summary: 'Stop impersonating and return to your own account',
  // Deliberately NOT behind `requireInternal`: the caller is currently the impersonated
  // (non-internal) user, so an internal check would lock them out of the exit. The
  // session's own `impersonatedBy` is the authorization.
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: { 'application/json': { schema: UserResponse } },
      description: 'Signed back in as yourself',
    },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an impersonation session' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerStopImpersonation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(stopImpersonationRoute, async (c) => {
    const targetId = c.get('user').id;
    const actor = await stopImpersonation(c, c.get('session'));

    c.get('log').info(
      { event: 'auth.impersonate.stop', actorId: actor.id, targetId },
      'impersonation stopped',
    );
    return c.json({ user: actor }, 200);
  });
}
