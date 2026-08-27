import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { userTotpSecrets } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { encryptSecret } from '../../lib/crypto.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { generateSecret, otpauthUri } from '../../services/totp.js';
import type { AppEnv } from '../../lib/types.js';
import { TotpSetupResponse } from './schemas.js';

const route = createRoute({
  method: 'post',
  path: '/v1/auth/me/totp/setup',
  operationId: 'setupMyTotp',
  tags: ['auth'],
  summary: 'Begin TOTP two-factor setup (returns a QR URI + secret)',
  middleware: [requireAuth, blockImpersonation] as const,
  responses: {
    200: { content: { 'application/json': { schema: TotpSetupResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Already enabled' },
  },
});

export function registerSetupMyTotp(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    if (user.totpEnabledAt) throw new HttpError(409, 'TOTP_ALREADY_ENABLED');

    const secret = generateSecret();
    // Replace any prior pending setup; the secret is stored AES-GCM-encrypted and only
    // becomes active once `enable` confirms a code (confirmedAt set there).
    await db.delete(userTotpSecrets).where(eq(userTotpSecrets.userId, user.id));
    await db.insert(userTotpSecrets).values({ userId: user.id, secret: encryptSecret(secret) });

    c.get('log').info({ event: 'auth.2fa.setup_started', userId: user.id }, '2FA setup started');
    return c.json({ otpauthUri: otpauthUri(user.email, secret), secret }, 200);
  });
}
