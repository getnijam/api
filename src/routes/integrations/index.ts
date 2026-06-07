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
import { registerGetOrgGithub } from './get-github.js';
import { registerInstallOrgGithub } from './install-github.js';
import { registerGithubCallback } from './callback-github.js';
import { registerUpdateOrgGithub } from './update-github.js';
import { registerDisconnectOrgGithub } from './disconnect-github.js';
import { registerListOrgGithubRepos } from './list-github-repos.js';
import { registerGetProjectGithub } from './get-project-github.js';
import { registerUpdateProjectGithub } from './update-project-github.js';

/** Register every integrations route (Slack + GitHub). All session-authed except the OAuth/setup callbacks. */
export function registerIntegrationRoutes(app: OpenAPIHono<AppEnv>): void {
  // Slack
  registerGetOrgSlack(app);
  registerInstallOrgSlack(app);
  registerSlackCallback(app); // public browser redirect target
  registerUpdateOrgSlack(app);
  registerDisconnectOrgSlack(app);
  registerListOrgSlackChannels(app);
  registerTestOrgSlack(app);
  registerGetProjectSlack(app);
  registerUpdateProjectSlack(app);

  // GitHub
  registerGetOrgGithub(app);
  registerInstallOrgGithub(app);
  registerGithubCallback(app); // public browser redirect target (App setup URL)
  registerUpdateOrgGithub(app);
  registerDisconnectOrgGithub(app);
  registerListOrgGithubRepos(app);
  registerGetProjectGithub(app);
  registerUpdateProjectGithub(app);
}
