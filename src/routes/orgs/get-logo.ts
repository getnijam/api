import { eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { apiError } from '../../lib/errors.js';
import { getObject } from '../../services/storage.js';
import type { AppEnv } from '../../lib/types.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Serve an org logo image. PUBLIC (no auth) so a cross-origin `<img src>` renders
 * without a cookie and logos can appear on shared links. Registered as a plain
 * Hono route (binary, not part of the OpenAPI/codegen surface).
 */
export function registerGetOrgLogo(app: OpenAPIHono<AppEnv>): void {
  app.get('/v1/orgs/:orgId/logo', async (c) => {
    const orgId = c.req.param('orgId');
    if (!UUID_RE.test(orgId)) return c.json(apiError('LOGO_NOT_FOUND'), 404);

    const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
    if (!org?.logoObjectKey) return c.json(apiError('LOGO_NOT_FOUND'), 404);

    const obj = await getObject(org.logoObjectKey);
    if (!obj) return c.json(apiError('LOGO_NOT_FOUND'), 404);

    c.header('Content-Type', org.logoContentType ?? obj.contentType ?? 'application/octet-stream');
    c.header('Cache-Control', 'public, max-age=300');
    return c.body(Readable.toWeb(obj.body) as unknown as ReadableStream);
  });
}
