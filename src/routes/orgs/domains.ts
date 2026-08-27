import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin, assertOrgMember } from '../../services/org.js';
import {
  listOrgDomains,
  addOrgDomain,
  verifyOrgDomain,
  setOrgDomainAutoJoin,
  removeOrgDomain,
} from '../../services/org-domains.js';
import type { AppEnv } from '../../lib/types.js';
import {
  OrgDomainsResponse,
  AddOrgDomainBody,
  UpdateOrgDomainBody,
  serializeOrgDomains,
} from './domain-schemas.js';

const listResponses = {
  200: { content: { 'application/json': { schema: OrgDomainsResponse } }, description: 'OK' },
  401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Pro plan required' },
  403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
  404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not found' },
  409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Domain already claimed' },
} as const;

const orgParam = z.object({ orgId: z.string().uuid() });
const domainParam = z.object({ orgId: z.string().uuid(), domainId: z.string().uuid() });

/** Assert the org is on Pro (auto-join is a Pro feature); 404 if the org vanished. */
async function assertProOrg(orgId: string): Promise<void> {
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  if (org.plan !== 'pro') throw new HttpError(402, 'DOMAIN_REQUIRES_PRO');
}

/** Serialize the org's current domain list (returned after every mutation). */
async function domainsFor(orgId: string): Promise<z.infer<typeof OrgDomainsResponse>> {
  return serializeOrgDomains(await listOrgDomains(orgId));
}

export function registerOrgDomainRoutes(app: OpenAPIHono<AppEnv>): void {
  // List domains (any member; viewable regardless of plan so a downgraded org can still
  // see/remove config, the upgrade prompt is driven by org.plan).
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/orgs/{orgId}/domains',
      operationId: 'listOrgDomains',
      tags: ['orgs'],
      summary: 'List the org verified email domains',
      middleware: [requireAuth] as const,
      request: { params: orgParam },
      responses: listResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgMember(c.get('user').id, orgId);
      return c.json(await domainsFor(orgId), 200);
    },
  );

  // Add a domain (admin, Pro-gated).
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/orgs/{orgId}/domains',
      operationId: 'addOrgDomain',
      tags: ['orgs'],
      summary: 'Add an email domain to verify for auto-join',
      middleware: [requireAuth, blockImpersonation] as const,
      request: {
        params: orgParam,
        body: { content: { 'application/json': { schema: AddOrgDomainBody } } },
      },
      responses: listResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertProOrg(orgId);
      const added = await addOrgDomain(orgId, c.req.valid('json').domain);
      c.get('log').info({ event: 'org.domain.added', orgId, userId: c.get('user').id, domainId: added.id }, 'org domain added');
      return c.json(await domainsFor(orgId), 200);
    },
  );

  // Verify a domain via its DNS TXT record (admin).
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/orgs/{orgId}/domains/{domainId}/verify',
      operationId: 'verifyOrgDomain',
      tags: ['orgs'],
      summary: 'Verify email domain ownership',
      middleware: [requireAuth, blockImpersonation] as const,
      request: { params: domainParam },
      responses: listResponses,
    }),
    async (c) => {
      const { orgId, domainId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await verifyOrgDomain(orgId, domainId);
      c.get('log').info({ event: 'org.domain.verified', orgId, userId: c.get('user').id, domainId }, 'org domain verified');
      return c.json(await domainsFor(orgId), 200);
    },
  );

  // Toggle auto-join for a domain (admin, Pro-gated). Enabling requires it be verified.
  app.openapi(
    createRoute({
      method: 'patch',
      path: '/v1/orgs/{orgId}/domains/{domainId}',
      operationId: 'updateOrgDomain',
      tags: ['orgs'],
      summary: 'Enable or disable auto-join for a domain',
      middleware: [requireAuth, blockImpersonation] as const,
      request: {
        params: domainParam,
        body: { content: { 'application/json': { schema: UpdateOrgDomainBody } } },
      },
      responses: listResponses,
    }),
    async (c) => {
      const { orgId, domainId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertProOrg(orgId);
      const { autoJoin } = c.req.valid('json');
      await setOrgDomainAutoJoin(orgId, domainId, autoJoin);
      c.get('log').info({ event: 'org.domain.auto_join', orgId, userId: c.get('user').id, domainId, autoJoin }, 'org domain auto-join set');
      return c.json(await domainsFor(orgId), 200);
    },
  );

  // Remove a domain (admin).
  app.openapi(
    createRoute({
      method: 'delete',
      path: '/v1/orgs/{orgId}/domains/{domainId}',
      operationId: 'removeOrgDomain',
      tags: ['orgs'],
      summary: 'Remove an email domain',
      middleware: [requireAuth, blockImpersonation] as const,
      request: { params: domainParam },
      responses: listResponses,
    }),
    async (c) => {
      const { orgId, domainId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await removeOrgDomain(orgId, domainId);
      c.get('log').info({ event: 'org.domain.removed', orgId, userId: c.get('user').id, domainId }, 'org domain removed');
      return c.json(await domainsFor(orgId), 200);
    },
  );
}
