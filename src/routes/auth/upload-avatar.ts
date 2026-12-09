import { createRoute, z } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { putObject, userAvatarKey } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';
import { UserResponse } from './schemas.js';

const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MiB
const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const errResponse = { content: { 'application/json': { schema: ApiErrorSchema } } };

const uploadAvatarRoute = createRoute({
  method: 'post',
  path: '/v1/auth/me/avatar',
  operationId: 'uploadMyAvatar',
  tags: ['auth'],
  summary: 'Upload your display picture (PNG/JPEG/WebP, max 2 MB)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    body: {
      content: {
        'multipart/form-data': {
          // Optional on purpose: a request with no file reaches the handler, which answers
          // with its own "No file provided." message.
          schema: z.object({
            file: z.any().optional().openapi({ type: 'string', format: 'binary' }),
          }),
        },
      },
    },
  },
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'Stored' },
    400: { ...errResponse, description: 'No file' },
    401: { ...errResponse, description: 'Not authenticated' },
    413: { ...errResponse, description: 'Image too large' },
    415: { ...errResponse, description: 'Unsupported image type' },
    502: { ...errResponse, description: 'Storage failure' },
  },
});

export function registerUploadMyAvatar(app: OpenAPIHono<AppEnv>): void {
  app.openapi(uploadAvatarRoute, async (c) => {
    const userId = c.get('user').id;
    const { file } = c.req.valid('form');
    if (!(file instanceof File)) {
      return c.json(apiError('VALIDATION_FAILED', { message: 'No file provided.' }), 400);
    }
    if (!ALLOWED_TYPES.has(file.type)) return c.json(apiError('AVATAR_INVALID_TYPE'), 415);
    if (file.size > MAX_AVATAR_BYTES) return c.json(apiError('AVATAR_TOO_LARGE'), 413);

    const buf = Buffer.from(await file.arrayBuffer());
    const key = userAvatarKey(userId);
    try {
      await putObject({ key, body: Readable.from(buf), contentType: file.type });
    } catch (err) {
      console.error('[nijam] user avatar upload failed:', err);
      Sentry.captureException(err);
      return c.json(apiError('AVATAR_UPLOAD_FAILED'), 502);
    }

    const [user] = await db
      .update(users)
      .set({
        avatarObjectKey: key,
        avatarContentType: file.type,
        avatarUpdatedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    c.get('log').info({ event: 'auth.avatar.updated', userId }, 'avatar updated');
    return c.json({ user: publicUser(user!) }, 200);
  });
}
