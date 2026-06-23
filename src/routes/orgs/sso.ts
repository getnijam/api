import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { assertOrgAdmin, assertOrgPro } from '../../services/org.js';
import {
  getSsoSettings,
  upsertConnection,
  deleteConnection,
  addDomain,
  verifyDomain,
  removeDomain,
} from '../../services/sso-admin.js';
import type { AppEnv } from '../../lib/types.js';
import {
  SsoSettingsResponse,
  UpsertSsoConnectionBody,
  AddSsoDomainBody,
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
const domainParam = z.object({ orgId: z.string().uuid(), domainId: z.string().uuid() });

/** The org's plan, asserting it's Pro (404 if the org vanished mid-request). */
async function assertProOrg(orgId: string): Promise<void> {
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  assertOrgPro(org);
}

export function registerSsoSettingsRoutes(app: OpenAPIHono<AppEnv>): void {
  // View the connection + domains (admin; viewable regardless of plan so a downgraded
  // org can still see/remove its config — the upgrade prompt is driven by org.plan).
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
      middleware: [requireAuth] as const,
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
      middleware: [requireAuth] as const,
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

  // Add a domain (Pro-gated).
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/orgs/{orgId}/sso/domains',
      operationId: 'addOrgSsoDomain',
      tags: ['orgs'],
      summary: 'Add an email domain to the SSO connection',
      middleware: [requireAuth] as const,
      request: {
        params: orgParam,
        body: { content: { 'application/json': { schema: AddSsoDomainBody } } },
      },
      responses: settingsResponses, // 409 DOMAIN_IN_USE thrown as HttpError, rendered by onError
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertProOrg(orgId);
      const added = c.req.valid('json').domain.trim().toLowerCase();
      const settings = await addDomain(orgId, added);
      const domainId = settings.domains.find((d) => d.domain === added)?.id;
      c.get('log').info({ event: 'sso.domain.added', orgId, userId: c.get('user').id, domainId }, 'sso domain added');
      return c.json(serializeSsoSettings(settings), 200);
    },
  );

  // Verify a domain via its DNS TXT record.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/orgs/{orgId}/sso/domains/{domainId}/verify',
      operationId: 'verifyOrgSsoDomain',
      tags: ['orgs'],
      summary: 'Verify SSO domain ownership',
      middleware: [requireAuth] as const,
      request: { params: domainParam },
      responses: settingsResponses,
    }),
    async (c) => {
      const { orgId, domainId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      const settings = await verifyDomain(orgId, domainId);
      c.get('log').info({ event: 'sso.domain.verified', orgId, userId: c.get('user').id, domainId }, 'sso domain verified');
      return c.json(serializeSsoSettings(settings), 200);
    },
  );

  // Remove a domain.
  app.openapi(
    createRoute({
      method: 'delete',
      path: '/v1/orgs/{orgId}/sso/domains/{domainId}',
      operationId: 'removeOrgSsoDomain',
      tags: ['orgs'],
      summary: 'Remove an SSO domain',
      middleware: [requireAuth] as const,
      request: { params: domainParam },
      responses: settingsResponses,
    }),
    async (c) => {
      const { orgId, domainId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      const settings = await removeDomain(orgId, domainId);
      c.get('log').info({ event: 'sso.domain.removed', orgId, userId: c.get('user').id, domainId }, 'sso domain removed');
      return c.json(serializeSsoSettings(settings), 200);
    },
  );
}
