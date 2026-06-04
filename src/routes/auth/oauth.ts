import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { getOAuthConfig, type OAuthProvider } from '../../services/oauth-config.js';
import { signState, verifyState, safeNext } from '../../services/oauth-state.js';
import { googleAuthorizeUrl, googleIdentity } from '../../services/oauth/google.js';
import { githubAuthorizeUrl, githubIdentity } from '../../services/oauth/github.js';
import { resolveOAuthLogin, OAuthLoginError } from '../../services/oauth-login.js';
import { createSession } from '../../services/session.js';
import type { OAuthIdentity } from '../../services/oauth/types.js';
import type { AppEnv } from '../../lib/types.js';

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

function isProvider(p: string): p is OAuthProvider {
  return p === 'google' || p === 'github';
}

function authorizeUrl(provider: OAuthProvider, state: string): string {
  return provider === 'google' ? googleAuthorizeUrl(state) : githubAuthorizeUrl(state);
}

function fetchIdentity(provider: OAuthProvider, code: string): Promise<OAuthIdentity> {
  return provider === 'google' ? googleIdentity(code) : githubIdentity(code);
}

/**
 * Google / GitHub social login. Two **plain** (non-OpenAPI) routes the web app
 * drives with top-level navigation (`<a href>`), so they always redirect rather
 * than return JSON — never called by the generated client.
 */
export function registerOAuthRoutes(app: OpenAPIHono<AppEnv>): void {
  // Begin the dance: mint a signed state and redirect to the provider's consent screen.
  app.get('/v1/auth/oauth/:provider/start', (c) => {
    const provider = c.req.param('provider');
    const next = safeNext(c.req.query('next'));
    if (!isProvider(provider)) return c.redirect(`${webUrl()}/login?oauthError=unavailable`);
    try {
      getOAuthConfig(provider); // 503 if the provider isn't configured
      const state = signState({ provider, next }); // 503 if OAUTH_STATE_SECRET unset
      return c.redirect(authorizeUrl(provider, state));
    } catch {
      // Not configured (or state secret missing) → bounce back with a friendly notice.
      return c.redirect(`${webUrl()}/login?oauthError=unavailable`);
    }
  });

  // Provider redirect target: verify state, resolve the user, set the session cookie,
  // and bounce into the app. Soft-fails to /login with an `oauthError` reason.
  app.get('/v1/auth/oauth/:provider/callback', async (c) => {
    const providerParam = c.req.param('provider');
    const code = c.req.query('code');
    const stateRaw = c.req.query('state');
    const denied = c.req.query('error');

    const fail = (reason: string) => c.redirect(`${webUrl()}/login?oauthError=${reason}`);
    if (!isProvider(providerParam)) return fail('unavailable');

    let next = '/orgs';
    try {
      const state = verifyState(stateRaw ?? '');
      next = state.next;
      if (state.provider !== providerParam) return fail('invalid'); // path/state mismatch
    } catch {
      return fail('invalid');
    }

    if (denied || !code) return fail('denied');

    try {
      const identity = await fetchIdentity(providerParam, code);
      const user = await resolveOAuthLogin(identity);
      await createSession(c, user.id);
      return c.redirect(`${webUrl()}${next}`);
    } catch (err) {
      if (err instanceof OAuthLoginError) return fail(err.reason);
      Sentry.captureException(err);
      console.error('[nijam] oauth callback failed', err);
      return fail('failed');
    }
  });
}
