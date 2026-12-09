import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { instanceLimits, isSignupOpen } from '../../lib/limits.js';
import { ssoConfig } from '../../lib/sso.js';
import { oauthProviderConfigured } from '../../services/oauth-config.js';
import type { AppEnv } from '../../lib/types.js';

/**
 * What this instance allows. Public: the sign-in and sign-up pages read it before
 * anyone is authenticated. It carries no secrets and no organization IDs.
 */
export const InstanceResponse = z
  .object({
    /** `null` means no limit. */
    limits: z.object({
      testsPerMonth: z.number().int().nullable(),
      orgsPerUser: z.number().int().nullable(),
    }),
    sso: z.object({
      enabled: z.boolean(),
      /** Password and Google/GitHub sign-in are turned off. */
      enforced: z.boolean(),
      /** Button label, for example "Okta". Null when the operator did not name it. */
      providerName: z.string().nullable(),
    }),
    /** Which social sign-in buttons work here. Both false when single sign-on is enforced. */
    oauth: z.object({ google: z.boolean(), github: z.boolean() }),
    /** False only when sign-up is turned off and at least one account exists. */
    signupOpen: z.boolean(),
  })
  .openapi('InstanceResponse');

const getInstanceRoute = createRoute({
  method: 'get',
  path: '/v1/instance',
  operationId: 'getInstance',
  tags: ['instance'],
  summary: 'Limits, single sign-on and sign-up settings of this instance',
  responses: {
    200: { content: { 'application/json': { schema: InstanceResponse } }, description: 'OK' },
  },
});

export function registerGetInstance(app: OpenAPIHono<AppEnv>): void {
  app.openapi(getInstanceRoute, async (c) => {
    const limits = instanceLimits();
    const sso = ssoConfig();
    const socialAllowed = !(sso?.enforced ?? false);
    return c.json(
      {
        limits: { testsPerMonth: limits.testsPerMonth, orgsPerUser: limits.orgsPerUser },
        sso: {
          enabled: sso !== null,
          enforced: sso?.enforced ?? false,
          providerName: sso?.providerName ?? null,
        },
        oauth: {
          google: socialAllowed && oauthProviderConfigured('google'),
          github: socialAllowed && oauthProviderConfigured('github'),
        },
        signupOpen: await isSignupOpen(),
      },
      200,
    );
  });
}
