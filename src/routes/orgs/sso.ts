import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin, assertOrgPro } from '../../services/org.js';
import {
  getSsoSettings,
  upsertConnection,
  deleteConnection,
} from '../../services/sso-admin.js';
import type { AppEnv } from '../../lib/types.js';
import {
  SsoSettingsResponse,
  UpsertSsoConnectionBody,
  serializeSsoSettings,
} from './sso-schemas.js';

const settingsResponses = {
  200: { content: { 'application/json': { schema: SsoSettingsResponse } }, description: 'OK' },
  401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Pro plan required' },
  403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
  404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
} as const;

const orgParam = z.object({ orgId: z.string().uuid() });

/** The org's plan, asserting it's Pro (404 if the org vanished mid-request). */
async function assertProOrg(orgId: string): Promise<void> {
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  assertOrgPro(org);
}

export function registerSsoSettingsRoutes(app: OpenAPIHono<AppEnv>): void {
  // View the connection + domains (admin; viewable regardless of plan so a downgraded
  // org can still see/remove its config, the upgrade prompt is driven by org.plan).
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/orgs/{orgId}/sso',
      operationId: 'getOrgSso',
      tags: ['orgs'],
      summary: 'Get the org SSO connection',
      middleware: [requireAuth] as const,
      request: { params: orgParam },
      responses: settingsResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      return c.json(serializeSsoSettings(await getSsoSettings(orgId)), 200);
    },
  );

  // Create / update the connection (Pro-gated).
  app.openapi(
    createRoute({
      method: 'put',
      path: '/v1/orgs/{orgId}/sso',
      operationId: 'upsertOrgSso',
      tags: ['orgs'],
      summary: 'Create or update the org SSO connection',
      middleware: [requireAuth, blockImpersonation] as const,
      request: {
        params: orgParam,
        body: { content: { 'application/json': { schema: UpsertSsoConnectionBody } } },
      },
      responses: settingsResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertProOrg(orgId);
      const settings = await upsertConnection(orgId, c.get('user').id, c.req.valid('json'));
      c.get('log').info({ event: 'sso.connection.saved', orgId, userId: c.get('user').id }, 'sso connection saved');
      return c.json(serializeSsoSettings(settings), 200);
    },
  );

  // Delete the connection.
  app.openapi(
    createRoute({
      method: 'delete',
      path: '/v1/orgs/{orgId}/sso',
      operationId: 'deleteOrgSso',
      tags: ['orgs'],
      summary: 'Delete the org SSO connection',
      middleware: [requireAuth, blockImpersonation] as const,
      request: { params: orgParam },
      responses: { ...settingsResponses, 204: { description: 'Deleted' } },
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await deleteConnection(orgId);
      c.get('log').info({ event: 'sso.connection.deleted', orgId, userId: c.get('user').id }, 'sso connection deleted');
      return c.body(null, 204);
    },
  );
}
