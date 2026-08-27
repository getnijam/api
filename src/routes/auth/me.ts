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
    const actorId = c.get('session').impersonatedBy;

    // Not an impersonation session, the overwhelmingly common case: no extra query.
    if (!actorId) {
      return c.json({ user: publicUser(user), impersonation: null }, 200);
    }

    const actor = await db.query.users.findFirst({ where: eq(users.id, actorId) });
    const impersonation = actor ? { actorId: actor.id, actorEmail: actor.email } : null;
    return c.json({ user: publicUser(user), impersonation }, 200);
  });
}
