import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { emailDomain, findActiveConnectionByDomain } from '../../services/sso-config.js';
import type { AppEnv } from '../../lib/types.js';

// Identity-first login: the web app asks for an email first, calls this to learn whether
// that domain has SSO, and only shows a password field when it doesn't. Unauthenticated
// (pre-login). Returns just a boolean — the same "does this domain use SSO" disclosure
// every identity-first login (Google/Microsoft/Slack) makes.
const SsoDiscoveryResponse = z
  .object({
    available: z.boolean(),
    /** True when the org requires SSO for this domain (password/social are blocked). */
    enforced: z.boolean(),
  })
  .openapi('SsoDiscoveryResponse');

const route = createRoute({
  method: 'get',
  path: '/v1/auth/sso/discovery',
  operationId: 'ssoDiscovery',
  tags: ['auth'],
  summary: 'Check whether SSO is available for an email address',
  request: { query: z.object({ email: z.string() }) },
  responses: {
    200: {
      content: { 'application/json': { schema: SsoDiscoveryResponse } },
      description: 'OK',
    },
  },
});

export function registerSsoDiscovery(app: OpenAPIHono<AppEnv>): void {
  app.openapi(route, async (c) => {
    const domain = emailDomain(c.req.valid('query').email);
    if (!domain) return c.json({ available: false, enforced: false }, 200);

    const conn = await findActiveConnectionByDomain(domain);
    if (!conn) return c.json({ available: false, enforced: false }, 200);

    // Re-check the Pro gate — SSO is only offered to Pro orgs (matches /start).
    const org = await db.query.orgs.findFirst({ where: eq(orgs.id, conn.orgId) });
    const available = Boolean(org && org.plan === 'pro');
    return c.json({ available, enforced: available && conn.enforced }, 200);
  });
}
