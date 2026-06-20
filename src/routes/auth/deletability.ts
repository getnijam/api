import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assessDeletion } from '../../services/account-deletion.js';
import type { AppEnv } from '../../lib/types.js';
import { DeletabilityResponse } from './schemas.js';

const route = createRoute({
  method: 'get',
  path: '/v1/auth/me/deletability',
  operationId: 'getMyDeletability',
  tags: ['auth'],
  summary: "Preview the impact of deleting the current user's account",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: DeletabilityResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

export function registerGetMyDeletability(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    return c.json(await assessDeletion(c.get('user').id), 200);
  });
}
