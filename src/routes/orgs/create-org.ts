import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { createOrg } from '../../services/org.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateOrgBody, OrgResponse, serializeOrg, blankToNull } from './schemas.js';

const createOrgRoute = createRoute({
  method: 'post',
  path: '/v1/orgs',
  operationId: 'createOrg',
  tags: ['orgs'],
  summary: 'Create an organization (the creator becomes its owner)',
  middleware: [requireAuth] as const,
  request: { body: { content: { 'application/json': { schema: CreateOrgBody } } } },
  responses: {
    201: { content: { 'application/json': { schema: OrgResponse } }, description: 'Created' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    403: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Per-account organization limit reached' },
  },
});

export function registerCreateOrg(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createOrgRoute, async (c) => {
    const body = c.req.valid('json');
    const org = await createOrg(
      c.get('user').id,
      {
        name: body.name.trim(),
        description: blankToNull(body.description),
        website: blankToNull(body.website),
        contactEmail: blankToNull(body.contactEmail),
      },
      c.get('user').email,
    );
    // The creator is seeded as admin (services/org.ts).
    c.get('log').info({ event: 'org.created', orgId: org.id, userId: c.get('user').id }, 'organization created');
    return c.json(serializeOrg(org, 'admin'), 201);
  });
}
