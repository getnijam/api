import { createRoute } from '@hono/zod-openapi';
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { issueVerificationToken } from '../../services/verification.js';
import { isSsoEnforced } from '../../lib/sso.js';
import { isSignupOpen } from '../../lib/limits.js';
import { hasPendingInvitation } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { SignupBody, SignupResponse } from './schemas.js';

const signupRoute = createRoute({
  method: 'post',
  path: '/v1/auth/signup',
  operationId: 'signup',
  tags: ['auth'],
  summary: 'Create an account and send a verification email',
  request: { body: { content: { 'application/json': { schema: SignupBody } } } },
  responses: {
    201: { content: { 'application/json': { schema: SignupResponse } }, description: 'Created' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid input' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Sign-up is turned off, or this instance requires single sign-on' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Email exists' },
  },
});

export function registerSignup(app: OpenAPIHono<AppEnv>): void {
  app.openapi(signupRoute, async (c) => {
    const { email, password, name, inviteToken } = c.req.valid('json');

    // With `SSO_ENFORCED` accounts come from the provider, never from this form.
    if (isSsoEnforced()) {
      return c.json(apiError('SSO_ENFORCED', { field: 'email' }), 403);
    }

    // `SIGNUP_DISABLED`: only someone holding a live invitation to this exact email may
    // register (and the very first account, see isSignupOpen).
    if (!(await isSignupOpen())) {
      const invited = inviteToken ? await hasPendingInvitation(email, inviteToken) : false;
      if (!invited) {
        c.get('log').info(
          { event: 'auth.signup.refused', method: 'password', reason: inviteToken ? 'invite_invalid' : 'no_invite' },
          'signup refused, sign-up is turned off',
        );
        return c.json(apiError('SIGNUP_DISABLED'), 403);
      }
    }

    const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (existing) {
      return c.json(apiError('EMAIL_ALREADY_EXISTS', { field: 'email' }), 409);
    }

    const passwordHash = await hash(password);
    const [user] = await db.insert(users).values({ email, passwordHash, name }).returning();

    await issueVerificationToken(user!.id, user!.email);

    c.get('log').info({ event: 'auth.signup', method: 'password', userId: user!.id }, 'signup');
    return c.json({ user: { id: user!.id, email: user!.email } }, 201);
  });
}
