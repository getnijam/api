import * as Sentry from '@sentry/node';
import type { Project, Run } from '../../db/schema/index.js';
import { NO_QUARANTINE, type QuarantineOutcome } from '../quarantine.js';
import { runWebUrl } from './format.js';
import { pickDriver, type PickedDriver } from './route.js';
import type { RunCounts, RunDisplayStatus, RunOutcome, ScmDriver } from './types.js';

/**
 * Provider-agnostic dispatch for the SCM integrations. Owns everything that is the
 * same for GitHub and GitLab: choosing the provider, gating on the per-project
 * override, the soft-fail contract, and the connection's health flip. A driver only
 * makes the API calls. See plans/GITLAB_PLAN.md.
 */

/** Whether this run is allowed to post: project not muted, branch on the allow-list. */
async function allowed(driver: ScmDriver, run: Run): Promise<boolean> {
  const setting = await driver.projectSetting(run.projectId);
  if (setting && !setting.enabled) return false;
  const branches = setting?.branches ?? [];
  if (branches.length > 0 && (!run.branch || !branches.includes(run.branch))) return false;
  return true;
}

/**
 * **Soft-fail by contract.** Both entry points are called fire-and-forget from the
 * ingest path, so nothing here may throw: a failure goes to Sentry and flips the
 * connection to `error` (which the UI renders as "Reconnect"). A body that actually
 * reached the provider clears a stale error; one that no-opped leaves health alone.
 */
async function softly(
  run: Run,
  orgId: string,
  label: string,
  body: (picked: PickedDriver) => Promise<boolean>,
): Promise<void> {
  let picked: PickedDriver | null = null;
  try {
    picked = await pickDriver(run, orgId);
    if (!picked) return;
    if (!(await allowed(picked.driver, run))) return;

    const posted = await body(picked);
    if (posted && picked.connection.status === 'error') await picked.driver.clearError(orgId);
  } catch (err) {
    const provider = picked?.driver.provider ?? 'scm';
    console.error(`[nijam] ${provider} dispatch (${label}) failed`, err);
    Sentry.captureException(err);
    if (picked) {
      try {
        await picked.driver.markError(orgId, err instanceof Error ? err.message : String(err));
      } catch {
        // best-effort
      }
    }
  }
}

/** Post the in-progress status/check when a run starts on a PR or MR. */
export async function dispatchRunStarted(input: { run: Run; project: Project }): Promise<void> {
  const { run, project } = input;
  await softly(run, project.orgId, 'start', async ({ driver, connection }) => {
    if (!run.commitSha || !connection.postChecks) return false;
    return driver.onRunStarted({ run, project, connection });
  });
}

/** Conclude the status/check and upsert the sticky comment when a run finalizes. */
export async function dispatchRunFinalized(input: {
  run: Run & { project: Project };
  counts: RunCounts;
  finishedAt: Date;
  quarantine?: QuarantineOutcome;
}): Promise<void> {
  const { run, counts, finishedAt, quarantine } = input;
  await softly(run, run.project.orgId, 'finalize', async ({ driver, connection }) => {
    const outcome = buildOutcome(run, counts, finishedAt, quarantine);
    return driver.onRunFinalized({ run, connection, outcome });
  });
}

function buildOutcome(
  run: Run & { project: Project },
  counts: RunCounts,
  finishedAt: Date,
  quarantine: QuarantineOutcome = NO_QUARANTINE,
): RunOutcome {
  // Quarantined failures do not block, but they are not nothing either: a run carrying
  // one is green-but-not-clean (`flaky`), never a plain `passed`.
  const quarantined = counts.quarantined ?? quarantine.count;
  const blocking = counts.failed - quarantined;
  const softlyImperfect = counts.flaky > 0 || quarantined > 0;
  const status: RunDisplayStatus = blocking > 0 ? 'failed' : softlyImperfect ? 'flaky' : 'passed';
  const durationSec = Math.max(
    0,
    Math.round((finishedAt.getTime() - run.startedAt.getTime()) / 1000),
  );
  return {
    status,
    passed: counts.passed,
    failed: counts.failed,
    flaky: counts.flaky,
    skipped: counts.skipped,
    total: counts.total,
    durationSec,
    runUrl: runWebUrl(run.project.orgId, run.project.id, run.id),
    projectName: run.project.name,
    framework: run.project.testFramework,
    branch: run.branch,
    commitSha: run.commitSha,
    quarantined,
    quarantinedTests: quarantine.tests,
  };
}

export type { RunCounts } from './types.js';
