import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { createSession } from '../../services/session.js';
import {
  deleteTwoFactorChallenge,
  resolveTwoFactorChallenge,
  verifyActiveSecondFactor,
} from '../../services/two-factor.js';
import type { AppEnv } from '../../lib/types.js';
import { Login2faBody, UserResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/auth/login/2fa',
  operationId: 'verifyLogin2fa',
  tags: ['auth'],
  summary: 'Complete sign-in by verifying a two-factor code',
  request: { body: { content: { 'application/json': { schema: Login2faBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'Signed in' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid code' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid or expired challenge' },
  },
});

export function registerLogin2fa(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const { challengeToken, code } = c.req.valid('json');

    const challenge = await resolveTwoFactorChallenge(challengeToken);
    if (!challenge) return c.json(apiError('TWO_FACTOR_CHALLENGE_INVALID'), 401);

    // A wrong code leaves the challenge alive (retry without re-entering the password);
    // only a correct code consumes it and mints the session.
    if (!(await verifyActiveSecondFactor(challenge.userId, code))) {
      c.get('log').info(
        { event: 'auth.login.2fa.failed', reason: 'invalid_code' },
        'login 2FA failed — invalid code',
      );
      return c.json(apiError('INVALID_TOTP_CODE', { field: 'code' }), 400);
    }

    const user = await db.query.users.findFirst({ where: eq(users.id, challenge.userId) });
    if (!user) return c.json(apiError('TWO_FACTOR_CHALLENGE_INVALID'), 401);

    await deleteTwoFactorChallenge(challenge.id);
    await createSession(c, user.id);
    c.get('log').info(
      { event: 'auth.login.success', method: 'password', userId: user.id },
      'login success',
    );
    return c.json({ user: publicUser(user) }, 200);
  });
}
