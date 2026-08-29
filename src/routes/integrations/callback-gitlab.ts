import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { getDataDb } from '../../db/data-db.js';
import { gitlabConnections } from '../../db/schema/index.js';
import { encryptSecret } from '../../lib/crypto.js';
import { assertOrgAdmin } from '../../services/org.js';
import { exchangeCode, fetchIdentity } from '../../services/scm/gitlab/oauth.js';
import { verifyState } from '../../services/scm/gitlab/state.js';
import type { AppEnv } from '../../lib/types.js';
import { webUrl } from './schemas.js';

/**
 * GitLab OAuth redirect target, the only unauthenticated GitLab route. GitLab sends
 * the browser here with `code` + our signed `state`. We verify the state (HMAC +
 * expiry), re-assert the initiating user is still an org admin, exchange the code
 * (the PKCE verifier is derived from that same state), read the authorizing user's
 * identity, encrypt both tokens, and upsert the connection. A plain (non-OpenAPI)
 * route because it always redirects the browser back to the web app.
 *
 * There is no "already claimed by another org" branch, unlike GitHub's setup callback:
 * an OAuth code is single-use and bound to this user's consent, so there is no
 * guessable id to hijack (plans/GITLAB_PLAN.md #7).
 */
export function registerGitlabCallback(app: OpenAPIHono<AppEnv>): void {
  app.get('/v1/integrations/gitlab/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const denied = c.req.query('error');

    // Without a valid state we don't know which org this was for → bounce to the picker.
    let orgId: string;
    let userId: string;
    try {
      ({ orgId, userId } = verifyState(state ?? ''));
    } catch {
      return c.redirect(`${webUrl()}/orgs?gitlabError=invalid`);
    }

    const back = (qs: string) => c.redirect(`${webUrl()}/orgs/${orgId}/integrations/gitlab?${qs}`);

    try {
      await assertOrgAdmin(userId, orgId); // 403/404 → caught below as a failed connect
      if (denied || !code || !state) return back('error=denied');

      const tokens = await exchangeCode(code, state);
      const identity = await fetchIdentity(tokens.accessToken);

      // Upsert: on reconnect refresh the tokens + identity + health, keeping the
      // behaviour toggles.
      const dataDb = await getDataDb(orgId);
      await dataDb
        .insert(gitlabConnections)
        .values({
          orgId,
          gitlabUserId: identity.id,
          gitlabUsername: identity.username,
          accessTokenEncrypted: encryptSecret(tokens.accessToken),
          refreshTokenEncrypted: encryptSecret(tokens.refreshToken),
          authedByUserId: userId,
          status: 'connected',
        })
        .onConflictDoUpdate({
          target: gitlabConnections.orgId,
          set: {
            gitlabUserId: identity.id,
            gitlabUsername: identity.username,
            accessTokenEncrypted: encryptSecret(tokens.accessToken),
            refreshTokenEncrypted: encryptSecret(tokens.refreshToken),
            authedByUserId: userId,
            status: 'connected',
            lastError: null,
            connectedAt: new Date(),
            updatedAt: new Date(),
          },
        });

      c.get('log').info({ event: 'integration.gitlab.connected', orgId }, 'gitlab connected');
      return back('connected=1');
    } catch (err) {
      Sentry.captureException(err);
      console.error('[nijam] gitlab oauth callback failed', err);
      return back('error=failed');
    }
  });
}
