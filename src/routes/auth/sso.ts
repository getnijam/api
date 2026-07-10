import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import { orgs } from '../../db/schema/index.js';
import { safeNext } from '../../services/oauth-state.js';
import {
  emailDomain,
  normalizeDomain,
  findActiveConnectionByDomain,
  loadConnection,
  clientConfigFor,
} from '../../services/sso-config.js';
import { createPkce, signSsoState, verifySsoState } from '../../services/sso-state.js';
import { discover } from '../../services/oidc/discovery.js';
import { buildAuthorizeUrl, exchangeAndFetchIdentity } from '../../services/oidc/oidc.js';
import { resolveSsoLogin, SsoLoginError } from '../../services/sso-login.js';
import { getMembership } from '../../services/org.js';
import { createSession } from '../../services/session.js';
import type { AppEnv } from '../../lib/types.js';

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

/**
 * Per-org enterprise SSO (OIDC) sign-in. **Plain** (non-OpenAPI) routes the web app
 * drives with top-level navigation (`<a href>`), so they always redirect rather than
 * return JSON, never called by the generated client. Soft-fails bounce back to
 * `/login?ssoError=<reason>` (mirrors the social-login oauth.ts contract).
 */
export function registerSsoRoutes(app: OpenAPIHono<AppEnv>): void {
  // Begin sign-in: resolve the org connection from the user's work-email domain,
  // mint a PKCE-bearing state, and redirect to the IdP's consent screen.
  app.get('/v1/auth/sso/start', async (c) => {
    const next = safeNext(c.req.query('next'));
    const fail = (reason: string) => c.redirect(`${webUrl()}/login?ssoError=${reason}`);
    const domain =
      emailDomain(c.req.query('email') ?? '') || normalizeDomain(c.req.query('domain') ?? '');
    if (!domain) return fail('no_connection');

    try {
      const conn = await findActiveConnectionByDomain(domain);
      if (!conn) return fail('no_connection');
      const org = await db.query.orgs.findFirst({ where: eq(orgs.id, conn.orgId) });
      // Pro gate (the feature is Pro-only, re-checked here at login, not just config).
      if (!org || org.plan !== 'pro') return fail('sso_unavailable');

      const discovery = await discover(conn.issuerUrl);
      const { verifier, challenge } = createPkce();
      const state = signSsoState({ connectionId: conn.id, next, verifier });
      return c.redirect(buildAuthorizeUrl(discovery, clientConfigFor(conn), state, challenge));
    } catch {
      // Discovery/config failure → friendly notice rather than a raw error to a browser.
      return fail('unavailable');
    }
  });

  // IdP-initiated launch: a per-org link (`/launch/<connectionId>`) an admin drops into
  // their identity provider's app tile / dashboard (Okta initiate-login URI, Entra home-page
  // URL, a Google launcher link, or a plain bookmark). The connection is in the URL, so it
  // works regardless of whether the provider forwards `iss` and sidesteps providers with a
  // shared issuer (Google). It just kicks off the same SP-initiated flow, the user is sent
  // to their IdP (where they already have a session) and bounced back signed in.
  app.get('/v1/auth/sso/launch/:connectionId', async (c) => {
    const next = safeNext(c.req.query('next'));
    const fail = (reason: string) => c.redirect(`${webUrl()}/login?ssoError=${reason}`);
    try {
      const conn = await loadConnection(c.req.param('connectionId'));
      if (!conn || conn.status !== 'active') return fail('no_connection');
      const org = await db.query.orgs.findFirst({ where: eq(orgs.id, conn.orgId) });
      if (!org || org.plan !== 'pro') return fail('sso_unavailable');

      const discovery = await discover(conn.issuerUrl);
      const { verifier, challenge } = createPkce();
      const state = signSsoState({ connectionId: conn.id, next, verifier });
      return c.redirect(buildAuthorizeUrl(discovery, clientConfigFor(conn), state, challenge));
    } catch {
      return fail('unavailable');
    }
  });

  // IdP redirect target. Verify state, exchange the code, resolve + provision the user,
  // set the session cookie, and bounce into the org they signed into.
  app.get('/v1/auth/sso/callback', async (c) => {
    const code = c.req.query('code');
    const denied = c.req.query('error');
    const fail = (reason: string) => c.redirect(`${webUrl()}/login?ssoError=${reason}`);

    let state;
    try {
      state = verifySsoState(c.req.query('state') ?? '');
    } catch {
      return c.redirect(`${webUrl()}/login?ssoError=invalid`);
    }
    if (denied || !code) return fail('denied');

    try {
      const conn = await loadConnection(state.connectionId);
      if (!conn) return fail('no_connection');
      const org = await db.query.orgs.findFirst({ where: eq(orgs.id, conn.orgId) });
      if (!org) return fail('no_connection');

      const discovery = await discover(conn.issuerUrl);
      const identity = await exchangeAndFetchIdentity(
        discovery,
        clientConfigFor(conn),
        code,
        state.verifier,
      );
      const user = await resolveSsoLogin(conn, org, identity);
      await createSession(c, user.id);
      c.get('log').info(
        { event: 'auth.login.success', method: 'sso', userId: user.id, orgId: org.id },
        'SSO login success',
      );

      // SSO authenticates but does not grant membership. Land members on the org they
      // signed into. A non-member is authenticated but not in the org (no auto-join, or
      // not invited yet), send them to the picker with the org name so it can explain
      // they need an invite (rather than nudging them to create a new org). An explicit
      // deep-link `next` (from the auth gate) is honored as-is.
      let dest = state.next;
      if (state.next === '/orgs') {
        const member = await getMembership(user.id, org.id);
        dest = member
          ? `/orgs/${org.id}/projects`
          : `/orgs?ssoOrg=${encodeURIComponent(org.name)}`;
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
