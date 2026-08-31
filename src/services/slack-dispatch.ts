import { and, desc, eq, isNotNull, lt } from 'drizzle-orm';
import * as Sentry from '@sentry/node';
import type { Db } from '../db/client.js';
import { getDataDb } from '../db/data-db.js';
import { runs } from '../db/schema/index.js';
import type { Run, Project, TestExecution, SlackIntegration } from '../db/schema/index.js';
import { testStatus } from './run-detail.js';
import type { RunAggregate } from './run-detail.js';
import {
  getOrgIntegration,
  getProjectSetting,
  decryptBotToken,
  markIntegrationError,
  clearIntegrationError,
} from './slack-config.js';
import { buildRunMessage } from './slack-message.js';
import type { RunMessageTest } from './slack-message.js';
import { postMessage } from './slack.js';
import { NO_QUARANTINE, type QuarantineOutcome } from './quarantine.js';

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

/** Did the previous finalized run on the same branch pass? (drives `regression`). */
async function previousRunPassed(dataDb: Db, run: Run): Promise<boolean | null> {
  if (!run.branch) return null;
  const prev = await dataDb.query.runs.findFirst({
    where: and(
      eq(runs.projectId, run.projectId),
      eq(runs.branch, run.branch),
      lt(runs.startedAt, run.startedAt),
      isNotNull(runs.finishedAt),
    ),
    orderBy: [desc(runs.startedAt)],
  });
  if (!prev) return null;
  return prev.status === 'passed';
}

async function shouldPost(
  dataDb: Db,
  integration: SlackIntegration,
  run: Run,
  summary: RunAggregate,
  // Failures that actually block. A run whose only failures are quarantined did not
  // break the build, so it must not fire the fail/regression triggers; `every` still
  // posts it, and the message names the quarantined tests either way.
  blockingFailed: number,
): Promise<boolean> {
  switch (integration.triggerMode) {
    case 'every':
      return true;
    case 'fail':
      return blockingFailed > 0;
    case 'failflaky':
      return blockingFailed > 0 || summary.flaky > 0;
    case 'regression': {
      // Strictly a failure right after a green run on the same branch. No previous
      // run, an unknown branch, or an already-failing previous run all stay quiet.
      if (blockingFailed === 0) return false;
      return (await previousRunPassed(dataDb, run)) === true;
    }
    default:
      return false;
  }
}

/** Top failed/flaky tests for the run (for the `full`-detail message body). */
function topTests(executions: TestExecution[]): RunMessageTest[] {
  const byTest = new Map<string, TestExecution[]>();
  for (const e of executions) {
    const list = byTest.get(e.testId);
    if (list) list.push(e);
    else byTest.set(e.testId, [e]);
  }
  const out: RunMessageTest[] = [];
  for (const attempts of byTest.values()) {
    const status = testStatus(attempts);
    if (status !== 'failed' && status !== 'flaky') continue;
    const ordered = [...attempts].sort((a, b) => a.retry - b.retry);
    const final = ordered[ordered.length - 1]!;
    out.push({ file: final.file, title: final.title, status, error: final.errorMessage });
  }
  // Failures before flakes, so the most actionable lines show first.
  const rank = (status: string) => (status === 'failed' ? 0 : 1);
  out.sort((a, b) => rank(a.status) - rank(b.status));
  return out;
}

export interface DispatchInput {
  run: Run & { project: Project };
  executions: TestExecution[];
  summary: RunAggregate;
  finishedAt: Date;
  /** Failed-but-quarantined tests, resolved once at finalize. Absent = none. */
  quarantine?: QuarantineOutcome;
}

/**
 * Post a Slack notification for a finalized run, if the run's org has Slack
 * connected and its rules match. **Soft-fail by contract**: this is called from
 * the reporter's finalize path, so it NEVER throws, a Slack/network error is
 * captured to Sentry and flips the integration to `error` (for the UI), but the
 * reporter only ever sees its `ok:true`.
 */
export async function dispatchRunNotification(input: DispatchInput): Promise<void> {
  const { run, executions, summary, finishedAt, quarantine = NO_QUARANTINE } = input;
  const blockingFailed = summary.failed - quarantine.count;
  const orgId = run.project.orgId;
  const dataDb = await getDataDb(orgId);
  try {
    const integration = await getOrgIntegration(orgId);
    if (!integration) return; // Slack not connected for this org

    const projectSetting = await getProjectSetting(run.projectId);
    if (projectSetting && !projectSetting.enabled) return; // project muted

    // Branch allow-list (per-project): when set, only post for those branches.
    // Empty list = no filter (post for every branch). A run with no branch is
    // excluded whenever a non-empty allow-list is configured.
    const branches = projectSetting?.branches ?? [];
    if (branches.length > 0 && (!run.branch || !branches.includes(run.branch))) return;

    // Project override wins, else the org default. If neither is set there's no
    // channel to post to, e.g. connected but a default channel was never *saved*
    // (the "Send test message" button can post to a not-yet-saved selection, which
    // is why a test can succeed while run-completion posts silently do nothing).
    const channelId = projectSetting?.channelId ?? integration.defaultChannelId;
    if (!channelId) return;

    if (!(await shouldPost(dataDb, integration, run, summary, blockingFailed))) return;

    const durationSec = Math.max(0, Math.round((finishedAt.getTime() - run.startedAt.getTime()) / 1000));
    const message = buildRunMessage({
      webUrl: webUrl(),
      orgId,
      project: { id: run.project.id, name: run.project.name },
      run: {
        id: run.id,
        branch: run.branch,
        commitSha: run.commitSha,
        authorEmail: run.authorEmail,
        authorName: run.authorName,
        ciProvider: run.ciProvider,
        ciRunUrl: run.ciRunUrl,
      },
      counts: {
        passed: summary.passed,
        failed: summary.failed,
        flaky: summary.flaky,
        skipped: summary.skipped,
        quarantined: quarantine.count,
        durationSec,
      },
      topTests: topTests(executions),
      detailLevel: integration.detailLevel,
      layout: integration.layout,
    });

    const token = decryptBotToken(integration);
    await postMessage(token, channelId, message);

    if (integration.status === 'error') await clearIntegrationError(orgId);
  } catch (err) {
    // Never surface to the reporter. Record for the operator (Sentry) and flip the
    // integration's health so the UI can prompt a reconnect.
    console.error('[nijam] slack dispatch failed', err);
    Sentry.captureException(err);
    try {
      await markIntegrationError(orgId, err instanceof Error ? err.message : String(err));
    } catch {
      // best-effort; the original error already went to Sentry
    }
  }
}
