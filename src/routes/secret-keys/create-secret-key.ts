import { createRoute, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { getDataDb } from '../../db/data-db.js';
import { projects } from '../../db/schema/index.js';
import type { Project } from '../../db/schema/index.js';
import { apiError, ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { blockImpersonation } from '../../middleware/block-impersonation.js';
import { assertOrgMember } from '../../services/org.js';
import { mintSecretKey } from '../../services/secret-keys.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateSecretKeyBody, SecretKeyCreatedResponse, serializeSecretKey } from './schemas.js';

const createSecretKeyRoute = createRoute({
  method: 'post',
  path: '/v1/orgs/{orgId}/secret-keys',
  operationId: 'createSecretKey',
  tags: ['secret-keys'],
  summary: 'Mint a secret key, ingest or read kind (returns the cleartext token once)',
  middleware: [requireAuth, blockImpersonation] as const,
  request: {
    params: z.object({ orgId: z.string().uuid() }),
    body: { content: { 'application/json': { schema: CreateSecretKeyBody } } },
  },
  responses: {
    201: { content: { 'application/json': { schema: SecretKeyCreatedResponse } }, description: 'Created' },
    401: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Not authenticated' },
    404: { content: { 'application/json': { schema: ApiErrorSchema } }, description: 'Org or project not found' },
  },
});

export function registerCreateSecretKey(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createSecretKeyRoute, async (c) => {
    const { orgId } = c.req.valid('param');
    const body = c.req.valid('json');
    await assertOrgMember(c.get('user').id, orgId); // 404 if not a member

    // For a project-scoped key, the project must live in this org (in the org's data DB
    // under BYOC). The key row itself always stays in the control DB.
    let project: Project | null = null;
    if (body.scope === 'project') {
      const dataDb = await getDataDb(orgId);
      project =
        (await dataDb.query.projects.findFirst({
          where: and(eq(projects.id, body.projectId!), eq(projects.orgId, orgId)),
        })) ?? null;
      if (!project) return c.json(apiError('PROJECT_NOT_FOUND'), 404);
    }

    const { key, token } = await mintSecretKey({
      orgId,
      projectId: project?.id ?? null,
      scope: body.scope,
      kind: body.kind,
      name: body.name,
      createdByUserId: c.get('user').id,
    });

    c.get('log').info(
      {
        event: 'key.created',
        keyId: key.id,
        kind: body.kind,
        ...(project ? { projectId: project.id } : { orgId }),
        userId: c.get('user').id,
      },
      'secret key created',
    );
    return c.json({ ...serializeSecretKey(key, project), token }, 201);
  });
}
