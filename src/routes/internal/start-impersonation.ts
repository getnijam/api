import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { requireInternal } from '../../middleware/require-internal.js';
import { impersonateLimit } from '../../middleware/rate-limit.js';
import { startImpersonation } from '../../services/impersonation.js';
import type { AppEnv } from '../../lib/types.js';
import { UserResponse } from '../auth/schemas.js';
import { StartImpersonationBody } from './schemas.js';

const startImpersonationRoute = createRoute({
  method: 'post',
  path: '/v1/internal/impersonate',
  operationId: 'startImpersonation',
  tags: ['internal'],
  summary: 'Sign in as another user (internal users only)',
  middleware: [impersonateLimit, requireAuth, requireInternal] as const,
  request: {
    body: { content: { 'application/json': { schema: StartImpersonationBody } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: UserResponse } },
      description: 'Now signed in as the target user',
    },
    400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'That user is you' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'That user is also an internal user' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an internal user, or no such user' },
    409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Already impersonating someone' },
  },
});

export function registerStartImpersonation(app: OpenAPIHono<AppEnv>): void {
  app.openapi(startImpersonationRoute, async (c) => {
    const { userId, reason } = c.req.valid('json');
    const actor = c.get('user');

    const target = await startImpersonation(
      c,
      actor,
      c.get('session'),
      userId,
      reason,
    );

    // `warn`, not `info`: this is the line worth alerting on, and it should stand out
    // in the stream. Ids only, per the no-PII-in-logs rule.
    c.get('log').warn(
      { event: 'auth.impersonate.start', actorId: actor.id, targetId: target.id },
      'impersonation started',
    );
    return c.json({ user: target }, 200);
  });
}
