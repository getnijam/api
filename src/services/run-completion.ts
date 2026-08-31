import { and, eq, isNull } from 'drizzle-orm';
import { getDataDb } from '../db/data-db.js';
import { runs, testExecutions } from '../db/schema/index.js';
import type { Run, Project } from '../db/schema/index.js';
import { buildRunDetail } from './run-detail.js';
import { dispatchRunNotification } from './slack-dispatch.js';
import { dispatchRunFinalized } from './scm/dispatch.js';
import { resolveQuarantinedFailures } from './quarantine.js';

/**
 * Finalize a run from its streamed executions. Derives run stats (reusing the same
 * testStatus the UI uses), then **atomically claims** the finalization, only the
 * call that flips the run from not-finished → finished updates a row, so concurrent
 * or re-sent completions finalize (and notify) **exactly once**. The Slack
 * notification fires only on the claiming call, fire-and-forget (soft-fail).
 *
 * Used by both the non-sharded per-run finalize and the post-matrix /complete step.
 */
export async function completeRunFromExecutions(
  run: Run & { project: Project },
  finishedAt: Date,
): Promise<{ completed: boolean }> {
  // Run + executions live in the org's data DB (the tenant DB under BYOC).
  const dataDb = await getDataDb(run.project.orgId);
  const executions = await dataDb.query.testExecutions.findMany({
    where: eq(testExecutions.runId, run.id),
  });
  const { summary } = buildRunDetail(executions, run);

  // Quarantined failures are resolved ONCE, here, and snapshotted onto the run below.
  // They still count in statFailed (the tests really did fail); what changes is whether
  // they block. See plans/QUARANTINE_PLAN.md.
  const quarantine = await resolveQuarantinedFailures(dataDb, run.projectId, executions);
  const blockingFailed = summary.failed - quarantine.count;

  const claimed = await dataDb
    .update(runs)
    .set({
      // The run's own status is the BLOCKING verdict: a run whose only failures are
      // quarantined did not break the build, so regression detection and pass-rate
      // rollups treat it as passed. The raw counts below stay truthful.
      status: blockingFailed > 0 ? 'failed' : 'passed',
      finishedAt,
      statTotal: summary.total,
      // Flaky tests ultimately passed, fold them into statPassed (and surface
      // separately in statFlaky), matching buildProjectRollup's pass-rate convention.
      statPassed: summary.passed + summary.flaky,
      statFailed: summary.failed,
      statSkipped: summary.skipped,
      statFlaky: summary.flaky,
      quarantinedFailed: quarantine.count,
      updatedAt: new Date(),
    })
    .where(and(eq(runs.id, run.id), isNull(runs.finishedAt)))
    .returning({ id: runs.id });

  if (claimed.length === 0) return { completed: false };

  void dispatchRunNotification({ run, executions, summary, finishedAt, quarantine });
  void dispatchRunFinalized({ run, counts: { ...summary, quarantined: quarantine.count }, finishedAt, quarantine });
  return { completed: true };
}
