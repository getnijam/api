import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { getDataDb } from '../../db/data-db.js';
import { githubInstallations } from '../../db/schema/index.js';
import { assertOrgAdmin } from '../../services/org.js';
import { fetchInstallation } from '../../services/scm/github/app.js';
import { getInstallationByGithubId, recordInstallationOwner } from '../../services/scm/github/config.js';
import { verifyState } from '../../services/scm/github/state.js';
import type { AppEnv } from '../../lib/types.js';
import { webUrl } from './schemas.js';

/**
 * GitHub App setup-redirect target (the app's "Setup URL"). The ONLY unauthenticated
 * GitHub route, GitHub sends the browser here after an install with `installation_id`
 * + our signed `state`. We verify the state, re-assert the initiating user is still an
 * org admin, read the installation's account identity, and upsert the connection. A
 * plain (non-OpenAPI) route because it always redirects the browser back to the web app.
 */
export function registerGithubCallback(app: OpenAPIHono<AppEnv>): void {
  app.get('/v1/integrations/github/setup', async (c) => {
    const installationId = c.req.query('installation_id');
    const state = c.req.query('state');

    // Without a valid state we don't know which org this was for → bounce to the picker.
    let orgId: string;
    let userId: string;
    try {
      ({ orgId, userId } = verifyState(state ?? ''));
    } catch {
      return c.redirect(`${webUrl()}/orgs?githubError=invalid`);
    }

    const back = (qs: string) => c.redirect(`${webUrl()}/orgs/${orgId}/integrations/github?${qs}`);

    try {
      await assertOrgAdmin(userId, orgId); // 403/404 → caught below as a failed connect
      if (!installationId) return back('error=denied');

      // Anti cross-tenant hijack: the signed state only proves the flow started for
      // THIS org, not that this org owns `installation_id` (it's a guessable integer
      // and the app JWT can read any of our installations). Refuse to link an
      // installation already claimed by a different org. NOTE: this doesn't fully
      // verify ownership of a not-yet-claimed installation, the complete fix is
      // OAuth-during-install (verify the GitHub user via `GET /user/installations`).
      const claimedElsewhere = await getInstallationByGithubId(installationId);
      if (claimedElsewhere && claimedElsewhere.orgId !== orgId) {
        console.warn('[nijam] github setup: installation already linked to another org');
        return back('error=claimed');
      }

      const meta = await fetchInstallation(installationId);

      // Upsert: on reconnect refresh the installation id + account + health, keeping
      // the behaviour toggles.
      const dataDb = await getDataDb(orgId);
      await dataDb
        .insert(githubInstallations)
        .values({
          orgId,
          installationId,
          accountLogin: meta.accountLogin,
          accountType: meta.accountType,
          authedByUserId: userId,
          status: 'connected',
        })
        .onConflictDoUpdate({
          target: githubInstallations.orgId,
          set: {
            installationId,
            accountLogin: meta.accountLogin,
            accountType: meta.accountType,
            authedByUserId: userId,
            status: 'connected',
            lastError: null,
            connectedAt: new Date(),
            updatedAt: new Date(),
          },
        });

      // Claim the installation id in the control-side ownership index (anti-hijack; the
      // installation row itself lives in the org's data DB under BYOC).
      await recordInstallationOwner(installationId, orgId);

      c.get('log').info(
        { event: 'integration.github.connected', orgId },
        'github connected',
      );
      return back('connected=1');
    } catch (err) {
      Sentry.captureException(err);
      console.error('[nijam] github setup callback failed', err);
      return back('error=failed');
    }
  });
}
