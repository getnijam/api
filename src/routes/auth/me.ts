import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import type { AppEnv } from '../../lib/types.js';
import { UserResponse } from './schemas.js';

const meRoute = createRoute({
  method: 'get',
  path: '/v1/auth/me',
  operationId: 'getMe',
  tags: ['auth'],
  summary: 'Return the currently authenticated user',
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: UserResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerMe(app: OpenAPIHono<AppEnv>): void {
  app.openapi(meRoute, (c) => {
    return c.json({ user: publicUser(c.get('user')) }, 200);
  });
}
