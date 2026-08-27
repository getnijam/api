import { createRoute } from '@hono/zod-openapi';
import { verify } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { userTotpBackupCodes, userTotpSecrets, users } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { verifyActiveSecondFactor } from '../../services/two-factor.js';
import type { AppEnv } from '../../lib/types.js';
import { AuthOkResponse, TotpReauthBody } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/auth/me/totp/disable',
  operationId: 'disableMyTotp',
  tags: ['auth'],
  summary: 'Disable two-factor authentication (re-auth required)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: TotpReauthBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: AuthOkResponse } }, description: 'Disabled' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Failed re-auth' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not enabled' },
  },
});

export function registerDisableMyTotp(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    const { password, code } = c.req.valid('json');
    if (!user.totpEnabledAt) throw new HttpError(409, 'TOTP_NOT_ENABLED');

    await reauthenticate(user.id, user.passwordHash, password, code);

    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.update(users).set({ totpEnabledAt: null, updatedAt: now }).where(eq(users.id, user.id));
      await tx.delete(userTotpSecrets).where(eq(userTotpSecrets.userId, user.id));
      await tx.delete(userTotpBackupCodes).where(eq(userTotpBackupCodes.userId, user.id));
    });

    c.get('log').info({ event: 'auth.2fa.disabled', userId: user.id }, '2FA disabled');
    return c.json({ ok: true as const }, 200);
  });
}

/**
 * Prove the account-holder is present before a sensitive 2FA change: their password if
 * the account has one, else a live TOTP / backup code (OAuth-only accounts). Shared by
 * disable + backup-code regeneration. Throws 400 on failure.
 */
export async function reauthenticate(
  userId: string,
  passwordHash: string | null,
  password: string | undefined,
  code: string | undefined,
): Promise<void> {
  if (passwordHash !== null) {
    const ok = password ? await verify(passwordHash, password) : false;
    if (!ok) throw new HttpError(400, 'WRONG_PASSWORD', { field: 'password' });
    return;
  }
  const ok = code ? await verifyActiveSecondFactor(userId, code) : false;
  if (!ok) throw new HttpError(400, 'INVALID_TOTP_CODE', { field: 'code' });
}
