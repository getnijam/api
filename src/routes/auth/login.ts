import { createRoute } from '@hono/zod-openapi';
import { hash, verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { createSession } from '../../services/session.js';
import { issueVerificationToken } from '../../services/verification.js';
import type { AppEnv } from '../../lib/types.js';
import { LoginBody, UserResponse } from './schemas.js';

// Computed once at startup. Equalizes verify timing when the email doesn't exist
// so attackers can't probe account existence via response latency.
const dummyHashPromise = hash('dummy_for_timing_protection_only');

const loginRoute = createRoute({
  method: 'post',
  path: '/v1/auth/login',
  operationId: 'login',
  tags: ['auth'],
  summary: 'Sign in with email and password',
  request: { body: { content: { 'application/json': { schema: LoginBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid credentials or unverified email' },
  },
});

export function registerLogin(app: OpenAPIHono<AppEnv>): void {
  app.openapi(loginRoute, async (c) => {
    const { email, password } = c.req.valid('json');
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });

    // CRITICAL: always run a verify, even when the user doesn't exist OR is an
    // OAuth-only account with no password. This keeps response timing constant so
    // attackers can't probe account existence (an OAuth-only account is
    // indistinguishable here from a wrong password — INVALID_CREDENTIALS either way).
    let ok = false;
    if (user?.passwordHash) {
      ok = await verify(user.passwordHash, password);
    } else {
      await verify(await dummyHashPromise, password);
    }

    if (!user || !ok) {
      return c.json(apiError('INVALID_CREDENTIALS'), 401);
    }

    if (!user.emailVerifiedAt) {
      await issueVerificationToken(user.id, user.email);
      return c.json(apiError('EMAIL_NOT_VERIFIED'), 401);
    }

    await createSession(c, user.id);
    return c.json({ user: publicUser(user) }, 200);
  });
}
