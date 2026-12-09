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
import { createTwoFactorChallenge } from '../../services/two-factor.js';
import { isSsoEnforced } from '../../lib/sso.js';
import type { AppEnv } from '../../lib/types.js';
import { LoginBody, LoginResult } from './schemas.js';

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
    200: { content: { 'application/json': { schema: LoginResult } }, description: 'Signed in, or a 2FA challenge to complete' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid credentials or unverified email' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'This instance requires single sign-on' },
  },
});

export function registerLogin(app: OpenAPIHono<AppEnv>): void {
  app.openapi(loginRoute, async (c) => {
    const { email, password } = c.req.valid('json');

    // With `SSO_ENFORCED` the instance has no password sign-in at all. An instance-level
    // fact (also in `GET /v1/instance`), so returning it leaks nothing about the account.
    if (isSsoEnforced()) {
      c.get('log').info(
        { event: 'auth.login.blocked', method: 'password', reason: 'sso_enforced' },
        'login blocked, this instance requires SSO',
      );
      return c.json(apiError('SSO_ENFORCED'), 403);
    }

    const user = await db.query.users.findFirst({ where: eq(users.email, email) });

    // CRITICAL: always run a verify, even when the user doesn't exist OR is an
    // OAuth-only account with no password. This keeps response timing constant so
    // attackers can't probe account existence (an OAuth-only account is
    // indistinguishable here from a wrong password, INVALID_CREDENTIALS either way).
    let ok = false;
    if (user?.passwordHash) {
      ok = await verify(user.passwordHash, password);
    } else {
      await verify(await dummyHashPromise, password);
    }

    if (!user || !ok) {
      c.get('log').info(
        { event: 'auth.login.failed', method: 'password', reason: 'invalid_credentials' },
        'login failed, invalid credentials',
      );
      return c.json(apiError('INVALID_CREDENTIALS'), 401);
    }

    if (!user.emailVerifiedAt) {
      await issueVerificationToken(user.id, user.email);
      c.get('log').info(
        { event: 'auth.login.failed', method: 'password', reason: 'email_not_verified', userId: user.id },
        'login failed, email not verified',
      );
      return c.json(apiError('EMAIL_NOT_VERIFIED'), 401);
    }

    // Password is correct, but 2FA is on: hold the session and hand back a short-lived
    // challenge. The client completes sign-in via POST /v1/auth/login/2fa.
    if (user.totpEnabledAt) {
      const challengeToken = await createTwoFactorChallenge(user.id);
      c.get('log').info(
        { event: 'auth.login.2fa_required', method: 'password', userId: user.id },
        'login, 2FA challenge issued',
      );
      return c.json({ twoFactorRequired: true as const, challengeToken }, 200);
    }

    await createSession(c, user.id);
    c.get('log').info(
      { event: 'auth.login.success', method: 'password', userId: user.id },
      'login success',
    );
    return c.json({ user: publicUser(user) }, 200);
  });
}
