import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { deleteCookie } from 'hono/cookie';
import { db } from '../../db/client.js';
import { sessions } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { SESSION_COOKIE } from '../../lib/cookies.js';
import { requireAuth } from '../../middleware/require-auth.js';
import type { AppEnv } from '../../lib/types.js';

const logoutRoute = createRoute({
  method: 'post',
  path: '/v1/auth/logout',
  operationId: 'logout',
  tags: ['auth'],
  summary: 'Sign out and destroy the current session',
  middleware: [requireAuth] as const,
  responses: {
    204: { description: 'Logged out' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerLogout(app: OpenAPIHono<AppEnv>): void {
  app.openapi(logoutRoute, async (c) => {
    await db.delete(sessions).where(eq(sessions.id, c.get('session').id));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    c.get('log').info({ event: 'auth.logout', userId: c.get('user').id }, 'logout');
    return c.body(null, 204);
  });
}
