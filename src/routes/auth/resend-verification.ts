import { createRoute } from '@hono/zod-openapi';
import { and, eq, isNull } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { emailVerificationTokens, users } from '../../db/schema/index.js';
import { issueVerificationToken } from '../../services/verification.js';
import type { AppEnv } from '../../lib/types.js';
import { ResendVerificationBody } from './schemas.js';

const resendVerificationRoute = createRoute({
  method: 'post',
  path: '/v1/auth/resend-verification',
  operationId: 'resendVerification',
  tags: ['auth'],
  summary: 'Resend the verification email (always returns 204, never leaks account existence)',
  request: { body: { content: { 'application/json': { schema: ResendVerificationBody } } } },
  responses: {
    204: { description: 'Accepted' },
  },
});

export function registerResendVerification(app: OpenAPIHono<AppEnv>): void {
  app.openapi(resendVerificationRoute, async (c) => {
    const { email } = c.req.valid('json');
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });

    // Always return 204, regardless of whether the user exists or is already verified.
    if (user && !user.emailVerifiedAt) {
      // Invalidate prior unused tokens — only one active token at a time.
      await db
        .update(emailVerificationTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(emailVerificationTokens.userId, user.id),
            isNull(emailVerificationTokens.usedAt),
          ),
        );
      await issueVerificationToken(user.id, user.email);
      c.get('log').info({ event: 'auth.email.verification_resent' }, 'verification email resent');
    }

    return c.body(null, 204);
  });
}
