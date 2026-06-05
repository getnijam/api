import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerCreateProject } from './create-project.js';
import { registerListProjects } from './list-projects.js';
import { registerGetProject } from './get-project.js';
import { registerUpdateProject } from './update-project.js';
import { registerDeleteProject } from './delete-project.js';
import { registerListProjectTests } from './list-tests.js';
import { registerListProjectFlakyTests } from './list-flaky-tests.js';
import { registerGetProjectFlakyTrend } from './get-flaky-trend.js';
import { registerGetProjectTest } from './get-test.js';

/** Register every project route on the app (all session-authed). */
export function registerProjectRoutes(app: OpenAPIHono<AppEnv>): void {
  registerCreateProject(app);
  registerListProjects(app);
  registerGetProject(app);
  registerUpdateProject(app);
  registerDeleteProject(app);
  registerListProjectTests(app);
  registerListProjectFlakyTests(app);
  registerGetProjectFlakyTrend(app);
  registerGetProjectTest(app);
}
