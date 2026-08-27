import { createRoute } from '@hono/zod-openapi';
import { hash, verify } from '@node-rs/argon2';
import { and, eq, ne } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { sessions, users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdatePasswordBody, AuthOkResponse } from './schemas.js';

const route = createRoute({
  method: 'put',
  path: '/v1/auth/me/password',
  operationId: 'updateMyPassword',
  tags: ['auth'],
  summary: 'Set or change the account password',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: UpdatePasswordBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: AuthOkResponse } }, description: 'OK' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Wrong current password' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerUpdatePassword(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    const session = c.get('session');
    const { currentPassword, newPassword } = c.req.valid('json');

    // An account that already has a password must prove the current one. An OAuth-only
    // account (no password yet) sets its first one, the live session is proof enough.
    if (user.passwordHash !== null) {
      const ok = currentPassword ? await verify(user.passwordHash, currentPassword) : false;
      if (!ok) return c.json(apiError('WRONG_PASSWORD', { field: 'currentPassword' }), 400);
    }

    const passwordHash = await hash(newPassword);
    await db.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, user.id));

    // Signs out every OTHER session (keep the one making the change).
    await db.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, session.id)));

    c.get('log').info({ event: 'auth.password.changed', userId: user.id }, 'password changed');
    return c.json({ ok: true as const }, 200);
  });
}
