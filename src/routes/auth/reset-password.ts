import { createRoute } from '@hono/zod-openapi';
import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { passwordResetTokens, sessions, users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { hashToken } from '../../lib/crypto.js';
import type { AppEnv } from '../../lib/types.js';
import { ResetPasswordBody, ResetResponse } from './schemas.js';

const resetPasswordRoute = createRoute({
  method: 'post',
  path: '/v1/auth/reset-password',
  operationId: 'resetPassword',
  tags: ['auth'],
  summary: 'Set a new password using a reset token',
  request: { body: { content: { 'application/json': { schema: ResetPasswordBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: ResetResponse } }, description: 'Password reset' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid, expired, or used token' },
  },
});

export function registerResetPassword(app: OpenAPIHono<AppEnv>): void {
  app.openapi(resetPasswordRoute, async (c) => {
    const { token, password } = c.req.valid('json');
    const tokenHash = hashToken(token);

    const record = await db.query.passwordResetTokens.findFirst({
      where: eq(passwordResetTokens.tokenHash, tokenHash),
    });

    if (!record) {
      return c.json(apiError('RESET_TOKEN_INVALID'), 400);
    }
    if (record.usedAt) {
      return c.json(apiError('RESET_TOKEN_USED'), 400);
    }
    if (record.expiresAt < new Date()) {
      return c.json(apiError('RESET_TOKEN_EXPIRED'), 400);
    }

    const passwordHash = await hash(password);

    await db.transaction(async (tx) => {
      await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(eq(passwordResetTokens.id, record.id));
      await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, record.userId));
      // Invalidate every existing session — a password reset signs the user out
      // everywhere, so a leaked/old session can't outlive the reset.
      await tx.delete(sessions).where(eq(sessions.userId, record.userId));
    });

    c.get('log').info({ event: 'auth.password.reset', userId: record.userId }, 'password reset via token');
    return c.json({ reset: true as const }, 200);
  });
}
