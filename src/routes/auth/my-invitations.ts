import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import {
  acceptInviteById,
  rejectInviteById,
  listUserPendingInvitations,
} from '../../services/org-invite.js';
import type { AppEnv } from '../../lib/types.js';
import {
  MyInvitationsResponse,
  AcceptMyInvitationResponse,
  AuthOkResponse,
} from './schemas.js';

const listRoute = createRoute({
  method: 'get',
  path: '/v1/auth/me/invitations',
  operationId: 'listMyInvitations',
  tags: ['auth'],
  summary: 'List pending org invitations addressed to the current user',
  middleware: [requireAuth] as const,
  responses: {
    200: {
      content: { 'application/json': { schema: MyInvitationsResponse } },
      description: 'OK',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
  },
});

const acceptRoute = createRoute({
  method: 'post',
  path: '/v1/auth/me/invitations/{invitationId}/accept',
  operationId: 'acceptMyInvitation',
  tags: ['auth'],
  summary: 'Accept a pending org invitation addressed to the current user',
  middleware: [requireAuth] as const,
  request: { params: z.object({ invitationId: z.string().uuid() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: AcceptMyInvitationResponse } },
      description: 'Joined',
    },
    400: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Expired',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
    402: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Free plan seat limit reached',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Email mismatch',
    },
    404: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not found',
    },
  },
});

const rejectRoute = createRoute({
  method: 'post',
  path: '/v1/auth/me/invitations/{invitationId}/reject',
  operationId: 'rejectMyInvitation',
  tags: ['auth'],
  summary: 'Decline a pending org invitation addressed to the current user',
  middleware: [requireAuth] as const,
  request: { params: z.object({ invitationId: z.string().uuid() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: AuthOkResponse } },
      description: 'Declined',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
    403: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Email mismatch',
    },
    404: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not found',
    },
  },
});

export function registerMyInvitations(app: OpenAPIHono<AppEnv>): void {
  app.openapi(listRoute, async (c) => {
    return c.json(
      { invitations: await listUserPendingInvitations(c.get('user').email) },
      200,
    );
  });
  app.openapi(acceptRoute, async (c) => {
    const result = await acceptInviteById(
      c.req.valid('param').invitationId,
      c.get('user'),
    );
    return c.json(result, 200);
  });
  app.openapi(rejectRoute, async (c) => {
    await rejectInviteById(c.req.valid('param').invitationId, c.get('user'));
    return c.json({ ok: true as const }, 200);
  });
}
