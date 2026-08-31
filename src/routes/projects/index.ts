import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerCreateProject } from './create-project.js';
import { registerListProjects } from './list-projects.js';
import { registerListAccessibleProjects } from './list-accessible-projects.js';
import { registerGetProject } from './get-project.js';
import { registerUpdateProject } from './update-project.js';
import { registerDeleteProject } from './delete-project.js';
import { registerListProjectTests } from './list-tests.js';
import { registerListProjectFlakyTests } from './list-flaky-tests.js';
import { registerListProjectFailingTests } from './list-failing-tests.js';
import { registerGetProjectFlakyTrend } from './get-flaky-trend.js';
import { registerGetProjectTest } from './get-test.js';
import { registerListProjectQuarantine } from './list-quarantine.js';
import { registerAddProjectQuarantine } from './add-quarantine.js';
import { registerRemoveProjectQuarantine } from './remove-quarantine.js';

/** Register every project route on the app (session-authed; reads marked with
 *  requireReadAccess also accept a secret key, see middleware/require-read-access). */
export function registerProjectRoutes(app: OpenAPIHono<AppEnv>): void {
  registerCreateProject(app);
  registerListProjects(app);
  registerListAccessibleProjects(app);
  registerGetProject(app);
  registerUpdateProject(app);
  registerDeleteProject(app);
  registerListProjectTests(app);
  registerListProjectFlakyTests(app);
  registerListProjectFailingTests(app);
  registerGetProjectFlakyTrend(app);
  registerGetProjectTest(app);
  registerListProjectQuarantine(app);
  registerAddProjectQuarantine(app);
  registerRemoveProjectQuarantine(app);
}
