import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import type { AppEnv } from '../../lib/types.js';
import { MeResponse } from './schemas.js';

const meRoute = createRoute({
  method: 'get',
  path: '/v1/auth/me',
  operationId: 'getMe',
  tags: ['auth'],
  summary: 'Return the currently authenticated user',
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: MeResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerMe(app: OpenAPIHono<AppEnv>): void {
  app.openapi(meRoute, async (c) => {
    const user = c.get('user');
    const session = c.get('session');
    const actorId = session.impersonatedBy;

    // Not an impersonation session, the overwhelmingly common case: no extra query.
    if (!actorId) {
      return c.json({ user: publicUser(user), impersonation: null }, 200);
    }

    const actor = await db.query.users.findFirst({ where: eq(users.id, actorId) });
    if (!actor) {
      return c.json({ user: publicUser(user), impersonation: null }, 200);
    }

    // Clamped at 0: `requireAuth` has already rejected a session past its expiry, so a
    // negative value here would only ever be clock jitter, never a real remaining time.
    const expiresInSeconds = Math.max(
      0,
      Math.round((session.expiresAt.getTime() - Date.now()) / 1000),
    );
    return c.json(
      {
        user: publicUser(user),
        impersonation: { actorId: actor.id, actorEmail: actor.email, expiresInSeconds },
      },
      200,
    );
  });
}
