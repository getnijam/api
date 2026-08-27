import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { ApiErrorSchema, HttpError } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgAdmin } from '../../services/org.js';
import {
  getByocConfig,
  updateByocConfig,
  deleteByocConfig,
  testByocConnection,
  byocEligible,
} from '../../services/byoc.js';
import type { AppEnv } from '../../lib/types.js';
import {
  ByocConfigResponse,
  ByocUpdateBody,
  ByocTestResponse,
  serializeByoc,
} from './byoc-schemas.js';

const orgParam = z.object({ orgId: z.string().uuid() });

const configResponses = {
  200: { content: { 'application/json': { schema: ByocConfigResponse } }, description: 'OK' },
  400: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Invalid config / bundle required' },
  401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
  402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Pro plan required' },
  403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
  404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
  409: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not empty' },
  502: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'DB/storage connection failed' },
} as const;

/**
 * Assert the org exists and is on Pro. BYOC is a Pro capability: enabling it waives the
 * org's metered usage (it pays the flat Pro base), it is not a separate plan.
 */
async function assertByocEligible(orgId: string): Promise<void> {
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  if (org.plan !== 'pro') throw new HttpError(402, 'BYOC_REQUIRES_PRO');
}

export function registerByocRoutes(app: OpenAPIHono<AppEnv>): void {
  // View the config (admin; viewable on any plan so a downgraded org can still see /
  // disable its setup). Secrets are never returned, only booleans that a secret is set.
  app.openapi(
    createRoute({
      method: 'get',
      path: '/v1/orgs/{orgId}/byoc',
      operationId: 'getOrgByoc',
      tags: ['orgs'],
      summary: 'Get the org bring-your-own-cloud config (secrets omitted)',
      middleware: [requireAuth] as const,
      request: { params: orgParam },
      responses: configResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      const config = await getByocConfig(orgId);
      return c.json(serializeByoc(config, await byocEligible(orgId, config)), 200);
    },
  );

  // Dry-run connection test (no persistence), so the UI can verify before saving.
  app.openapi(
    createRoute({
      method: 'post',
      path: '/v1/orgs/{orgId}/byoc/test',
      operationId: 'testOrgByoc',
      tags: ['orgs'],
      summary: 'Test the provided BYOC database and/or storage connection',
      middleware: [requireAuth, blockImpersonation] as const,
      request: {
        params: orgParam,
        body: { content: { 'application/json': { schema: ByocUpdateBody } } },
      },
      responses: {
        200: { content: { 'application/json': { schema: ByocTestResponse } }, description: 'Test result' },
        401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
        402: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Pro plan required' },
        403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not an admin' },
        404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org not found' },
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertByocEligible(orgId);
      return c.json(await testByocConnection(c.req.valid('json')), 200);
    },
  );

  // Create / update the config (Pro-gated). Enabling BYO-DB migrates the tenant schema;
  // enabling BYO-storage probes the bucket. Only allowed on an org with no projects yet.
  app.openapi(
    createRoute({
      method: 'put',
      path: '/v1/orgs/{orgId}/byoc',
      operationId: 'updateOrgByoc',
      tags: ['orgs'],
      summary: 'Configure bring-your-own-cloud database and/or storage for the org',
      middleware: [requireAuth, blockImpersonation] as const,
      request: {
        params: orgParam,
        body: { content: { 'application/json': { schema: ByocUpdateBody } } },
      },
      responses: configResponses,
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await assertByocEligible(orgId);
      const config = await updateByocConfig(orgId, c.req.valid('json'));
      c.get('log').info({ event: 'byoc.config.updated', orgId, userId: c.get('user').id }, 'byoc config updated');
      return c.json(serializeByoc(config, await byocEligible(orgId, config)), 200);
    },
  );

  // Disable BYOC entirely (revert to managed DB + R2). The customer's own-cloud data is
  // left untouched. Admin-only; allowed on any plan so a downgraded org can turn it off.
  app.openapi(
    createRoute({
      method: 'delete',
      path: '/v1/orgs/{orgId}/byoc',
      operationId: 'deleteOrgByoc',
      tags: ['orgs'],
      summary: 'Disable bring-your-own-cloud and revert the org to managed storage/DB',
      middleware: [requireAuth, blockImpersonation] as const,
      request: { params: orgParam },
      responses: { ...configResponses, 204: { description: 'Disabled' } },
    }),
    async (c) => {
      const { orgId } = c.req.valid('param');
      await assertOrgAdmin(c.get('user').id, orgId);
      await deleteByocConfig(orgId);
      c.get('log').info({ event: 'byoc.config.deleted', orgId, userId: c.get('user').id }, 'byoc config deleted');
      return c.body(null, 204);
    },
  );
}
