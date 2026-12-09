import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { apiError } from '../../lib/errors.js';
import { ssoConfig, ssoRedirectUri } from '../../lib/sso.js';
import type { SsoConfig } from '../../lib/sso.js';
import { safeNext } from '../../services/oauth-state.js';
import { createPkce, signSsoState, verifySsoState } from '../../services/sso-state.js';
import { discover } from '../../services/oidc/discovery.js';
import { buildAuthorizeUrl, exchangeAndFetchIdentity } from '../../services/oidc/oidc.js';
import type { OidcClientConfig } from '../../services/oidc/oidc.js';
import { resolveSsoLogin, SsoLoginError } from '../../services/sso-login.js';
import { getMembership } from '../../services/org.js';
import { createSession } from '../../services/session.js';
import type { AppEnv } from '../../lib/types.js';

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

function clientConfig(sso: SsoConfig): OidcClientConfig {
  return { clientId: sso.clientId, clientSecret: sso.clientSecret, redirectUri: ssoRedirectUri() };
}

/**
 * Instance-wide single sign-on (OIDC), configured in env (lib/sso.ts). **Plain**
 * (non-OpenAPI) routes the web app drives with top-level navigation (`<a href>`), so
 * they redirect rather than return JSON and are never called by the generated client.
 * Soft-fails bounce back to `/login?ssoError=<reason>` (mirrors the social-login
 * oauth.ts contract). With single sign-on off, both routes answer 404.
 */
export function registerSsoRoutes(app: OpenAPIHono<AppEnv>): void {
  // Begin sign-in: mint a PKCE-bearing state and redirect to the provider. This is also
  // the link to put on a provider's app tile (Okta initiate-login URI, Entra home-page URL).
  app.get('/v1/auth/sso/start', async (c) => {
    const sso = ssoConfig();
    if (!sso) return c.json(apiError('NOT_FOUND'), 404);
    const next = safeNext(c.req.query('next'));
    try {
      const discovery = await discover(sso.issuerUrl);
      const { verifier, challenge } = createPkce();
      const state = signSsoState({ next, verifier });
      return c.redirect(buildAuthorizeUrl(discovery, clientConfig(sso), state, challenge));
    } catch (err) {
      // Discovery failure (provider down, wrong issuer) → a friendly notice on the
      // sign-in page rather than a raw error to a navigating browser.
      c.get('log').error({ event: 'auth.sso.error', err }, 'sso start failed');
      return c.redirect(`${webUrl()}/login?ssoError=unavailable`);
    }
  });

  // Provider redirect target, the URI operators register. Verify state, exchange the
  // code, resolve + provision the user, set the session cookie, and bounce into the app.
  app.get('/v1/auth/sso/callback', async (c) => {
    const sso = ssoConfig();
    if (!sso) return c.json(apiError('NOT_FOUND'), 404);
    const code = c.req.query('code');
    const denied = c.req.query('error');
    const fail = (reason: string) => c.redirect(`${webUrl()}/login?ssoError=${reason}`);

    let state;
    try {
      state = verifySsoState(c.req.query('state') ?? '');
    } catch {
      return fail('invalid');
    }
    if (denied || !code) return fail('denied');

    try {
      const discovery = await discover(sso.issuerUrl);
      const identity = await exchangeAndFetchIdentity(
        discovery,
        clientConfig(sso),
        code,
        state.verifier,
      );
      const user = await resolveSsoLogin(sso, identity);
      await createSession(c, user.id);
      c.get('log').info(
        { event: 'auth.login.success', method: 'sso', userId: user.id },
        'SSO login success',
      );

      // A member of the auto-join org lands in it; everyone else on the org picker. An
      // explicit deep-link `next` (from the auth gate) is honored as-is.
      let dest = state.next;
      if (state.next === '/orgs' && sso.autoJoinOrgId) {
        const member = await getMembership(user.id, sso.autoJoinOrgId);
        if (member) dest = `/orgs/${sso.autoJoinOrgId}/projects`;
      }
      return c.redirect(`${webUrl()}${dest}`);
    } catch (err) {
      if (err instanceof SsoLoginError) {
        c.get('log').info(
          { event: 'auth.login.failed', method: 'sso', reason: err.reason },
          'SSO login failed',
        );
        return fail(err.reason);
      }
      Sentry.captureException(err);
      c.get('log').error({ event: 'auth.sso.error', err }, 'sso callback failed');
      return fail('failed');
    }
  });
}
