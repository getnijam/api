import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerCreateRun } from './create-run.js';
import { registerFinalizeRun } from './finalize-run.js';
import { registerCompleteRun } from './complete-run.js';
import { registerCreateExecutions } from './create-executions.js';
import { registerPlanRun } from './plan-run.js';
import { registerGetFailedTests } from './get-failed-tests.js';
import { registerUploadArtifact } from './upload-artifact.js';
import { registerListRuns } from './list-runs.js';
import { registerListRunFilters } from './list-run-filters.js';
import { registerGetRun } from './get-run.js';
import { registerGetRunLocation } from './get-run-location.js';
import { registerDeleteRun } from './delete-run.js';
import { registerGetRunFileTests } from './get-run-file-tests.js';
import { registerGetRunTimeline } from './get-run-timeline.js';
import { registerGetArtifactUrl } from './get-artifact-url.js';
import { registerUploadRunSource } from './upload-source.js';
import { registerGetRunSource } from './get-source.js';

/** Register every run/ingest route on the app. */
export function registerRunRoutes(app: OpenAPIHono<AppEnv>): void {
  // Ingest (authenticated via Bearer secret key)
  registerCreateRun(app);
  registerFinalizeRun(app);
  registerCompleteRun(app);
  registerCreateExecutions(app);
  registerPlanRun(app);
  registerUploadArtifact(app);
  registerUploadRunSource(app);
  // Fetch the prior run's failed tests (ingest-key authed; identifiers only).
  registerGetFailedTests(app);
  // Read (session-authed, membership-scoped)
  registerListRunFilters(app);
  registerListRuns(app);
  registerGetRun(app);
  registerGetRunLocation(app);
  registerDeleteRun(app);
  registerGetRunFileTests(app);
  registerGetRunTimeline(app);
  registerGetArtifactUrl(app);
  registerGetRunSource(app);
}
