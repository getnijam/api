import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerGetOrgSlack } from './get-slack.js';
import { registerInstallOrgSlack } from './install-slack.js';
import { registerSlackCallback } from './callback-slack.js';
import { registerUpdateOrgSlack } from './update-slack.js';
import { registerDisconnectOrgSlack } from './disconnect-slack.js';
import { registerListOrgSlackChannels } from './list-channels.js';
import { registerTestOrgSlack } from './test-slack.js';
import { registerGetProjectSlack } from './get-project-slack.js';
import { registerUpdateProjectSlack } from './update-project-slack.js';

/** Register every integrations route (Slack). All session-authed except the OAuth callback. */
export function registerIntegrationRoutes(app: OpenAPIHono<AppEnv>): void {
  registerGetOrgSlack(app);
  registerInstallOrgSlack(app);
  registerSlackCallback(app); // public browser redirect target
  registerUpdateOrgSlack(app);
  registerDisconnectOrgSlack(app);
  registerListOrgSlackChannels(app);
  registerTestOrgSlack(app);
  registerGetProjectSlack(app);
  registerUpdateProjectSlack(app);
}
