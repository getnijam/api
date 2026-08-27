import { createRoute, z } from '@hono/zod-openapi';
import { and, eq, ne } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { oauthAccounts } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import type { AppEnv } from '../../lib/types.js';
import { OAuthAccountsResponse, AuthOkResponse } from './schemas.js';

const listRoute = createRoute({
  method: 'get',
  path: '/v1/auth/me/oauth',
  operationId: 'listMyOAuthAccounts',
  tags: ['auth'],
  summary: "List the signed-in user's linked social logins",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: OAuthAccountsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

const unlinkRoute = createRoute({
  method: 'delete',
  path: '/v1/auth/me/oauth/{provider}',
  operationId: 'unlinkMyOAuthAccount',
  tags: ['auth'],
  summary: 'Unlink a social login from the signed-in user',
  middleware: [requireAuth, blockImpersonation] as const,
  request: { params: z.object({ provider: z.enum(['google', 'github']) }) },
  responses: {
    200: { content: { 'application/json': { schema: AuthOkResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Last login method' },
  },
});

export function registerOAuthAccounts(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listRoute, async (c) => {
    const user = c.get('user');
    const rows = await db.query.oauthAccounts.findMany({
      where: eq(oauthAccounts.userId, user.id),
    });
    return c.json(
      {
        accounts: rows.map((r) => ({
          provider: r.provider,
          email: r.email,
          createdAt: r.createdAt.toISOString(),
        })),
      },
      200,
    );
  });

  app.openapi(unlinkRoute, async (c) => {
    const user = c.get('user');
    const { provider } = c.req.valid('param');

    // Don't strand the user: after removing this provider they must still have a way
    // to sign in, a password OR another linked provider.
    const others = await db.query.oauthAccounts.findMany({
      where: and(eq(oauthAccounts.userId, user.id), ne(oauthAccounts.provider, provider)),
    });
    if (user.passwordHash === null && others.length === 0) {
      return c.json(apiError('LAST_LOGIN_METHOD'), 409);
    }

    await db
      .delete(oauthAccounts)
      .where(and(eq(oauthAccounts.userId, user.id), eq(oauthAccounts.provider, provider)));
    c.get('log').info({ event: 'auth.oauth.unlinked', userId: user.id, provider }, 'oauth account unlinked');
    return c.json({ ok: true as const }, 200);
  });
}
