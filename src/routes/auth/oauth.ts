import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import {
  getOAuthConfig,
  type OAuthProvider,
} from '../../services/oauth-config.js';
import {
  signState,
  verifyState,
  safeNext,
} from '../../services/oauth-state.js';
import {
  googleAuthorizeUrl,
  googleIdentity,
} from '../../services/oauth/google.js';
import {
  githubAuthorizeUrl,
  githubIdentity,
} from '../../services/oauth/github.js';
import {
  resolveOAuthLogin,
  linkProviderToUser,
  OAuthLoginError,
  OAuthLinkError,
} from '../../services/oauth-login.js';
import { createSession } from '../../services/session.js';
import { isSsoEnforced } from '../../services/sso-config.js';
import { requireAuth } from '../../middleware/require-auth.js';
import type { OAuthIdentity } from '../../services/oauth/types.js';
import type { AppEnv } from '../../lib/types.js';

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

function isProvider(p: string): p is OAuthProvider {
  return p === 'google' || p === 'github';
}

function authorizeUrl(provider: OAuthProvider, state: string): string {
  return provider === 'google'
    ? googleAuthorizeUrl(state)
    : githubAuthorizeUrl(state);
}

function fetchIdentity(
  provider: OAuthProvider,
  code: string,
): Promise<OAuthIdentity> {
  return provider === 'google' ? googleIdentity(code) : githubIdentity(code);
}

/**
 * Google / GitHub social login + account linking. **Plain** (non-OpenAPI) routes the
 * web app drives with top-level navigation (`<a href>`), so they always redirect
 * rather than return JSON — never called by the generated client.
 */
export function registerOAuthRoutes(app: OpenAPIHono<AppEnv>): void {
  // Begin sign-in: mint a 'login' state and redirect to the provider's consent screen.
  app.get('/v1/auth/oauth/:provider/start', (c) => {
    const provider = c.req.param('provider');
    const next = safeNext(c.req.query('next'));
    if (!isProvider(provider))
      return c.redirect(`${webUrl()}/login?oauthError=unavailable`);
    try {
      getOAuthConfig(provider); // 503 if the provider isn't configured
      const state = signState({ provider, next, mode: 'login' });
      return c.redirect(authorizeUrl(provider, state));
    } catch {
      // Not configured (or state secret missing) → bounce back with a friendly notice.
      return c.redirect(`${webUrl()}/login?oauthError=unavailable`);
    }
  });

  // Begin "connect from settings": only a signed-in user can link — the state carries
  // their id (signed), so the callback binds the provider to THIS account. requireAuth
  // passes because the same-site session cookie rides along on the top-level nav.
  app.get('/v1/auth/oauth/:provider/link', requireAuth, (c) => {
    const provider = c.req.param('provider');
    const next = safeNext(c.req.query('next'));
    const back = (reason: string) =>
      c.redirect(`${webUrl()}${next}?connectError=${reason}`);
    if (!isProvider(provider)) return back('unavailable');
    try {
      getOAuthConfig(provider);
      const state = signState({
        provider,
        next,
        mode: 'link',
        userId: c.get('user').id,
      });
      return c.redirect(authorizeUrl(provider, state));
    } catch {
      return back('unavailable');
    }
  });

  // Provider redirect target (shared by login + link). Verifies state, then either
  // signs the user in (login) or attaches the provider to the signed-in user (link),
  // and bounces back into the app. Soft-fails with an `oauthError` reason.
  app.get('/v1/auth/oauth/:provider/callback', async (c) => {
    const providerParam = c.req.param('provider');
    const code = c.req.query('code');
    const stateRaw = c.req.query('state');
    const denied = c.req.query('error');

    // Decode state first — it tells us the mode and where to bounce on failure.
    let state;
    try {
      state = verifyState(stateRaw ?? '');
    } catch {
      return c.redirect(`${webUrl()}/login?oauthError=invalid`);
    }
    if (!isProvider(providerParam) || state.provider !== providerParam) {
      return c.redirect(`${webUrl()}/login?oauthError=invalid`);
    }

    const isLink = state.mode === 'link';
    // Link mode returns to the page it started from with `connected`/`connectError`
    // (the account-menu component reacts to those); login mode returns to /login with
    // `oauthError` (the login page reacts to that). Keeping them distinct stops the
    // account dialog from re-opening on a login failure, and vice versa.
    const failBase = isLink ? `${webUrl()}${state.next}` : `${webUrl()}/login`;
    const failParam = isLink ? 'connectError' : 'oauthError';
    const fail = (reason: string) =>
      c.redirect(`${failBase}?${failParam}=${reason}`);

    if (denied || !code) return fail('denied');

    try {
      const identity = await fetchIdentity(providerParam, code);

      if (isLink) {
        if (!state.userId) return fail('failed');
        await linkProviderToUser(state.userId, identity);
        return c.redirect(
          `${webUrl()}${state.next}?connected=${providerParam}`,
        );
      }

      // SSO is enforced for this email's organization — a social login isn't allowed for
      // it. The provider already gave us a verified email on an enforced domain, so rather
      // than dead-ending with an error, forward them straight into the SSO flow: one click
      // on "Continue with Google/GitHub" still lands them signed in, via the IdP.
      if (identity.email && (await isSsoEnforced(identity.email))) {
        c.get('log').info(
          { event: 'auth.login.redirect_sso', method: providerParam, reason: 'sso_enforced' },
          'social login forwarded to SSO (enforced)',
        );
        return c.redirect(
          `/v1/auth/sso/start?email=${encodeURIComponent(identity.email)}` +
            `&next=${encodeURIComponent(state.next)}`,
        );
      }

      const user = await resolveOAuthLogin(identity);
      await createSession(c, user.id);
      c.get('log').info(
        { event: 'auth.login.success', method: providerParam, userId: user.id },
        'social login success',
      );
      // Land returning users on their last-opened org. Only when `next` is the generic
      // picker default — an explicit deep-link `next` (from the auth gate) is honored.
      const dest =
        state.next === '/orgs' && user.lastOrgId
          ? `/orgs/${user.lastOrgId}/projects`
          : state.next;
      return c.redirect(`${webUrl()}${dest}`);
    } catch (err) {
      if (err instanceof OAuthLoginError || err instanceof OAuthLinkError) {
        c.get('log').info(
          { event: 'auth.login.failed', method: providerParam, reason: err.reason },
          'social login failed',
        );
        return fail(err.reason);
      }
      Sentry.captureException(err);
      c.get('log').error({ event: 'auth.oauth.error', method: providerParam, err }, 'oauth callback failed');
      return fail('failed');
    }
  });
}
