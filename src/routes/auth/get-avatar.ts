import { eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { apiError } from '../../lib/errors.js';
import { getObject } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Serve a user's avatar image. PUBLIC (no auth) so a cross-origin `<img src>`
 * renders without a cookie. Plain Hono route (binary, outside the OpenAPI surface).
 */
export function registerGetUserAvatar(app: OpenAPIHono<AppEnv>): void {
  app.get('/v1/users/:userId/avatar', async (c) => {
    const userId = c.req.param('userId');
    if (!UUID_RE.test(userId)) return c.json(apiError('AVATAR_NOT_FOUND'), 404);

    const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user?.avatarObjectKey) return c.json(apiError('AVATAR_NOT_FOUND'), 404);

    const obj = await getObject(user.avatarObjectKey);
    if (!obj) return c.json(apiError('AVATAR_NOT_FOUND'), 404);

    c.header('Content-Type', user.avatarContentType ?? obj.contentType ?? 'application/octet-stream');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(Readable.toWeb(obj.body) as unknown as ReadableStream);
  });
}
