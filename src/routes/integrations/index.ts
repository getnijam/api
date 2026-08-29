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
import { registerGetOrgGitlab } from './get-gitlab.js';
import { registerInstallOrgGitlab } from './install-gitlab.js';
import { registerGitlabCallback } from './callback-gitlab.js';
import { registerUpdateOrgGitlab } from './update-gitlab.js';
import { registerDisconnectOrgGitlab } from './disconnect-gitlab.js';
import { registerListOrgGitlabProjects } from './list-gitlab-projects.js';
import { registerGetProjectGitlab } from './get-project-gitlab.js';
import { registerUpdateProjectGitlab } from './update-project-gitlab.js';

/** Register every integrations route (Slack + GitHub + GitLab). All session-authed except the OAuth/setup callbacks. */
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

  // GitLab
  registerGetOrgGitlab(app);
  registerInstallOrgGitlab(app);
  registerGitlabCallback(app); // public browser redirect target (OAuth callback)
  registerUpdateOrgGitlab(app);
  registerDisconnectOrgGitlab(app);
  registerListOrgGitlabProjects(app);
  registerGetProjectGitlab(app);
  registerUpdateProjectGitlab(app);
}
