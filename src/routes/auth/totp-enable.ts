import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { userTotpBackupCodes, userTotpSecrets, users } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { decryptSecret } from '../../lib/crypto.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { generateBackupCodes, verifyTotp } from '../../services/totp.js';
import type { AppEnv } from '../../lib/types.js';
import { BackupCodesResponse, TotpCodeBody } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/auth/me/totp/enable',
  operationId: 'enableMyTotp',
  tags: ['auth'],
  summary: 'Confirm a TOTP code to enable two-factor (returns backup codes)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: TotpCodeBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: BackupCodesResponse } }, description: 'Enabled' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid code' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Already enabled' },
  },
});

export function registerEnableMyTotp(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    const { code } = c.req.valid('json');
    if (user.totpEnabledAt) throw new HttpError(409, 'TOTP_ALREADY_ENABLED');

    const secretRow = await db.query.userTotpSecrets.findFirst({
      where: eq(userTotpSecrets.userId, user.id),
    });
    if (!secretRow) throw new HttpError(400, 'TOTP_NOT_SETUP');
    if (!verifyTotp(decryptSecret(secretRow.secret), code)) {
      throw new HttpError(400, 'INVALID_TOTP_CODE', { field: 'code' });
    }

    const { codes, hashes } = generateBackupCodes();
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx.update(userTotpSecrets).set({ confirmedAt: now }).where(eq(userTotpSecrets.userId, user.id));
      await tx.update(users).set({ totpEnabledAt: now, updatedAt: now }).where(eq(users.id, user.id));
      // Fresh enable → no stale codes should exist, but clear defensively then insert.
      await tx.delete(userTotpBackupCodes).where(eq(userTotpBackupCodes.userId, user.id));
      await tx.insert(userTotpBackupCodes).values(hashes.map((codeHash) => ({ userId: user.id, codeHash })));
    });

    c.get('log').info({ event: 'auth.2fa.enabled', userId: user.id }, '2FA enabled');
    return c.json({ backupCodes: codes }, 200);
  });
}
