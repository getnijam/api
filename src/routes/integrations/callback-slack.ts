import type { OpenAPIHono } from '@hono/zod-openapi';
import * as Sentry from '@sentry/node';
import { getDataDb } from '../../db/data-db.js';
import { slackIntegrations } from '../../db/schema/index.js';
import { encryptSecret } from '../../lib/crypto.js';
import { assertOrgAdmin } from '../../services/org.js';
import { exchangeCode } from '../../services/slack.js';
import { verifyState } from '../../services/slack-state.js';
import type { AppEnv } from '../../lib/types.js';
import { webUrl } from './schemas.js';

/**
 * Slack OAuth redirect target. This is the ONLY unauthenticated route, Slack
 * sends the user's browser here with `code` + our signed `state`. We verify the
 * state (HMAC + expiry), re-assert the initiating user is still an org admin,
 * exchange the code for a bot token, encrypt it, and upsert the connection. It's
 * a plain (non-OpenAPI) route because it always redirects the browser back to the
 * web app, it's never called by the generated client.
 */
export function registerSlackCallback(app: OpenAPIHono<AppEnv>): void {
  app.get('/v1/integrations/slack/callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const denied = c.req.query('error');

    // Without a valid state we don't even know which org this was for → bounce to
    // the org picker rather than guessing.
    let orgId: string;
    let userId: string;
    try {
      ({ orgId, userId } = verifyState(state ?? ''));
    } catch {
      return c.redirect(`${webUrl()}/orgs?slackError=invalid`);
    }

    const back = (qs: string) => c.redirect(`${webUrl()}/orgs/${orgId}/integrations/slack?${qs}`);

    try {
      await assertOrgAdmin(userId, orgId); // 403/404 → caught below as a failed connect
      if (denied || !code) return back('error=denied');

      const install = await exchangeCode(code);

      // Upsert the connection. On reconnect we refresh the token + workspace +
      // health, but preserve the existing routing/behaviour config.
      const dataDb = await getDataDb(orgId);
      await dataDb
        .insert(slackIntegrations)
        .values({
          orgId,
          slackTeamId: install.teamId,
          slackTeamName: install.teamName,
          botTokenEncrypted: encryptSecret(install.botToken),
          botUserId: install.botUserId,
          authedByUserId: userId,
          status: 'connected',
        })
        .onConflictDoUpdate({
          target: slackIntegrations.orgId,
          set: {
            slackTeamId: install.teamId,
            slackTeamName: install.teamName,
            botTokenEncrypted: encryptSecret(install.botToken),
            botUserId: install.botUserId,
            authedByUserId: userId,
            status: 'connected',
            lastError: null,
            connectedAt: new Date(),
            updatedAt: new Date(),
          },
        });

      c.get('log').info(
        { event: 'integration.slack.connected', orgId },
        'slack connected',
      );
      return back('connected=1');
    } catch (err) {
      Sentry.captureException(err);
      console.error('[nijam] slack oauth callback failed', err);
      return back('error=failed');
    }
  });
}
