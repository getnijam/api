import { createRoute } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { users } from '../../db/schema/index.js';
import { ApiErrorSchema } from '../../lib/errors.js';
import { publicUser } from '../../lib/user.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgMember } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { SetLastOrgBody, UserResponse } from './schemas.js';

// Remember the org the user most recently opened, so the next sign-in lands them
// straight there instead of the /orgs picker. The frontend calls this on entering an
// org layout (deduped). Membership is asserted, so a non-member gets the org's own
// 404 and we never persist an org the user can't actually visit.
const setLastOrgRoute = createRoute({
  method: 'put',
  path: '/v1/auth/me/last-org',
  operationId: 'setMyLastOrg',
  tags: ['auth'],
  summary:
    'Remember the org the user most recently opened (post-login landing)',
  middleware: [requireAuth] as const,
  request: {
    body: { content: { 'application/json': { schema: SetLastOrgBody } } },
  },
  responses: {
    200: {
      content: { 'application/json': { schema: UserResponse } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
    404: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Org not found',
    },
  },
});

export function registerSetLastOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(setLastOrgRoute, async (c) => {
    const { orgId } = c.req.valid('json');
    const me = c.get('user');
    await assertOrgMember(me.id, orgId); // 404 for non-members (anti-enumeration)
    const [user] = await db
      .update(users)
      .set({ lastOrgId: orgId, updatedAt: new Date() })
      .where(eq(users.id, me.id))
      .returning();
    return c.json({ user: publicUser(user!) }, 200);
  });
}
