import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { emailVerificationTokens, users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { hashToken } from '../../lib/crypto.js';
import type { AppEnv } from '../../lib/types.js';
import { VerifyEmailBody, VerifiedResponse } from './schemas.js';

const verifyEmailRoute = createRoute({
  method: 'post',
  path: '/v1/auth/verify-email',
  operationId: 'verifyEmail',
  tags: ['auth'],
  summary: 'Verify an email address with a token from the verification email',
  request: { body: { content: { 'application/json': { schema: VerifyEmailBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: VerifiedResponse } }, description: 'Verified' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid, expired, or used token' },
  },
});

export function registerVerifyEmail(app: OpenAPIHono<AppEnv>): void {
  app.openapi(verifyEmailRoute, async (c) => {
    const { token } = c.req.valid('json');
    const tokenHash = hashToken(token);

    const record = await db.query.emailVerificationTokens.findFirst({
      where: eq(emailVerificationTokens.tokenHash, tokenHash),
    });

    if (!record) {
      return c.json(apiError('VERIFICATION_TOKEN_INVALID'), 400);
    }
    if (record.usedAt) {
      return c.json(apiError('VERIFICATION_TOKEN_USED'), 400);
    }
    if (record.expiresAt < new Date()) {
      return c.json(apiError('VERIFICATION_TOKEN_EXPIRED'), 400);
    }

    await db.transaction(async (tx) => {
      await tx
        .update(emailVerificationTokens)
        .set({ usedAt: new Date() })
        .where(eq(emailVerificationTokens.id, record.id));
      await tx
        .update(users)
        .set({ emailVerifiedAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, record.userId));
    });

    c.get('log').info({ event: 'auth.email.verified', userId: record.userId }, 'email verified');
    return c.json({ verified: true as const }, 200);
  });
}
