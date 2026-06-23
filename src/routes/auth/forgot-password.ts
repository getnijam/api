import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { issuePasswordResetToken } from '../../services/password-reset.js';
import type { AppEnv } from '../../lib/types.js';
import { ForgotPasswordBody } from './schemas.js';

const forgotPasswordRoute = createRoute({
  method: 'post',
  path: '/v1/auth/forgot-password',
  operationId: 'forgotPassword',
  tags: ['auth'],
  summary: 'Send a password reset email (always returns 204, never leaks account existence)',
  request: { body: { content: { 'application/json': { schema: ForgotPasswordBody } } } },
  responses: {
    204: { description: 'Accepted' },
  },
});

export function registerForgotPassword(app: OpenAPIHono<AppEnv>): void {
  app.openapi(forgotPasswordRoute, async (c) => {
    const { email } = c.req.valid('json');
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });

    // Always return 204, regardless of whether the user exists. Only verified
    // accounts can reset (an unverified account has never proven email ownership).
    if (user && user.emailVerifiedAt) {
      await issuePasswordResetToken(user.id, user.email);
    }

    c.get('log').info({ event: 'auth.password.reset_requested' }, 'password reset requested');
    return c.body(null, 204);
  });
}
