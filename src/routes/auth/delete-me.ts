import { createRoute } from '@hono/zod-openapi';
import { verify } from '@node-rs/argon2';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { deleteCookie } from 'hono/cookie';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { SESSION_COOKIE } from '../../lib/cookies.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { deleteAccount } from '../../services/account-deletion.js';
import type { AppEnv } from '../../lib/types.js';
import { AuthOkResponse, DeleteMeBody } from './schemas.js';

const route = createRoute({
  method: 'delete',
  path: '/v1/auth/me',
  operationId: 'deleteMe',
  tags: ['auth'],
  summary: 'Permanently delete the current user account',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: DeleteMeBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: AuthOkResponse } }, description: 'Deleted' },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Wrong password' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Sole admin of a shared org' },
  },
});

export function registerDeleteMe(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const user = c.get('user');
    const { password } = c.req.valid('json');

    // Accounts with a password must re-enter it. OAuth-only accounts rely on the live
    // session + the client's type-your-email confirmation.
    if (user.passwordHash !== null) {
      const ok = password ? await verify(user.passwordHash, password) : false;
      if (!ok) throw new HttpError(400, 'WRONG_PASSWORD', { field: 'password' });
    }

    // Throws 409 SOLE_ORG_ADMIN (with the blocking-org list) if any org is unresolved.
    await deleteAccount(user.id);

    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    c.get('log').info({ event: 'auth.account.deleted', userId: user.id }, 'account deleted');
    return c.json({ ok: true as const }, 200);
  });
}
