import { createRoute } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { deleteObject } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { UserResponse } from './schemas.js';

const deleteAvatarRoute = createRoute({
  method: 'delete',
  path: '/v1/auth/me/avatar',
  operationId: 'deleteMyAvatar',
  tags: ['auth'],
  summary: 'Remove your display picture',
  middleware: [requireAuth, blockImpersonation] as const,
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'Removed' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerDeleteMyAvatar(app: OpenAPIHono<AppEnv>): void {
  app.openapi(deleteAvatarRoute, async (c) => {
    const current = c.get('user');
    if (current.avatarObjectKey) {
      try {
        await deleteObject(current.avatarObjectKey);
      } catch (err) {
        // Best-effort: clear the row even if R2 delete fails (object becomes orphaned).
        console.error('[nijam] user avatar delete failed:', err);
        Sentry.captureException(err);
      }
    }

    const [user] = await db
      .update(users)
      .set({
        avatarObjectKey: null,
        avatarContentType: null,
        avatarUpdatedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(users.id, current.id))
      .returning();

    c.get('log').info({ event: 'auth.avatar.removed', userId: current.id }, 'avatar removed');
    return c.json({ user: publicUser(user!) }, 200);
  });
}
