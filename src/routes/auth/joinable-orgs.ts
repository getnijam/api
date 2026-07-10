import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { listJoinableOrgs } from '../../services/org-domains.js';
import { joinOrgByDomain } from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import { JoinableOrgsResponse, AcceptMyInvitationResponse } from './schemas.js';

const listRoute = createRoute({
  method: 'get',
  path: '/v1/auth/me/joinable-orgs',
  operationId: 'listJoinableOrgs',
  tags: ['auth'],
  summary: 'List orgs the current user can join by their verified email domain',
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { 'application/json': { schema: JoinableOrgsResponse } }, description: 'OK' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  },
});

const joinRoute = createRoute({
  method: 'post',
  path: '/v1/auth/me/joinable-orgs/{orgId}/join',
  operationId: 'joinOrgByDomain',
  tags: ['auth'],
  summary: 'Join an org via its verified auto-join domain',
  middleware: [requireAuth] as const,
  request: { params: z.object({ orgId: z.string().uuid() }) },
  responses: {
    200: { content: { 'application/json': { schema: AcceptMyInvitationResponse } }, description: 'Joined' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not eligible to join' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
  },
});

export function registerJoinableOrgs(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listRoute, async (c) => {
    return c.json({ organizations: await listJoinableOrgs(c.get('user')) }, 200);
  });
  app.openapi(joinRoute, async (c) => {
    const result = await joinOrgByDomain(c.req.valid('param').orgId, c.get('user'));
    c.get('log').info(
      { event: 'org.domain.joined', orgId: result.orgId, userId: c.get('user').id },
      'user joined org by verified domain',
    );
    return c.json(result, 200);
  });
}
