import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import type { AppEnv } from '../../lib/types.js';
import { UpdateMeBody, UserResponse } from './schemas.js';

const updateMeRoute = createRoute({
  method: 'patch',
  path: '/v1/auth/me',
  operationId: 'updateMe',
  tags: ['auth'],
  summary: "Update the current user's profile",
  middleware: [requireAuth, blockImpersonation] as const,
  request: { body: { content: { 'application/json': { schema: UpdateMeBody } } } },
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerUpdateMe(app: OpenAPIHono<AppEnv>): void {
  app.openapi(updateMeRoute, async (c) => {
    const { name } = c.req.valid('json');
    const trimmed = name?.trim();
    const [user] = await db
      .update(users)
      .set({ name: trimmed ? trimmed : null, updatedAt: new Date() })
      .where(eq(users.id, c.get('user').id))
      .returning();
    c.get('log').info({ event: 'auth.profile.updated', userId: c.get('user').id }, 'profile updated');
    return c.json({ user: publicUser(user!) }, 200);
  });
}
