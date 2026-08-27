import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { userTotpBackupCodes } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { generateBackupCodes } from '../../services/totp.js';
import type { AppEnv } from '../../lib/types.js';
import { reauthenticate } from './totp-disable.js';
import { BackupCodesResponse, TotpReauthBody } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/auth/me/totp/backup-codes',
  operationId: 'regenerateMyBackupCodes',
  tags: ['auth'],
  summary: 'Regenerate two-factor backup codes (re-auth required)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: TotpReauthBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: BackupCodesResponse } }, description: 'OK' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Failed re-auth' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not enabled' },
  },
});

export function registerRegenerateMyBackupCodes(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    const { password, code } = c.req.valid('json');
    if (!user.totpEnabledAt) throw new HttpError(409, 'TOTP_NOT_ENABLED');

    await reauthenticate(user.id, user.passwordHash, password, code);

    const { codes, hashes } = generateBackupCodes();
    await db.transaction(async (tx) => {
      // Regenerating invalidates every prior code (used or not).
      await tx.delete(userTotpBackupCodes).where(eq(userTotpBackupCodes.userId, user.id));
      await tx.insert(userTotpBackupCodes).values(hashes.map((codeHash) => ({ userId: user.id, codeHash })));
    });

    c.get('log').info({ event: 'auth.2fa.backup_codes_regenerated', userId: user.id }, '2FA backup codes regenerated');
    return c.json({ backupCodes: codes }, 200);
  });
}
