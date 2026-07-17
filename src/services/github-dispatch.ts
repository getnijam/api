import * as Sentry from '@sentry/node';
import { and, desc, eq, isNotNull, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { getDataDb } from '../db/data-db.js';
import { runs } from '../db/schema/index.js';
import type { Project, Run } from '../db/schema/index.js';
import { githubConfigured, getInstallationOctokit } from './github-app.js';
import {
  createCheckRun,
  createIssueComment,
  updateCheckRun,
  updateIssueComment,
} from './github-api.js';
import {
  clearInstallationError,
  getOrgInstallation,
  getProjectGithubSetting,
  markInstallationError,
} from './github-config.js';
import {
  buildComment,
  checkOutput,
  conclusionFor,
  type RunDisplayStatus,
  type RunOutcome,
} from './github-message.js';

export interface RunCounts {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
}

const webBase = (): string => (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
const runWebUrl = (orgId: string, projectId: string, runId: string): string =>
  `${webBase()}/orgs/${orgId}/projects/${projectId}/runs/${runId}`;
const checkName = (projectName: string): string => `Nijam · ${projectName}`;

/** Whether a run is eligible for GitHub posting (connected, enabled, branch allowed). */
async function gate(run: Run, orgId: string) {
  if (!githubConfigured() || !run.repository) return null;
  const installation = await getOrgInstallation(orgId);
  if (!installation) return null;
  const projectSetting = await getProjectGithubSetting(run.projectId);
  if (projectSetting && !projectSetting.enabled) return null;
  const branches = projectSetting?.branches ?? [];
  if (branches.length > 0 && (!run.branch || !branches.includes(run.branch))) return null;
  return installation;
}

/**
 * Post an in-progress check when a run starts on a PR. **Soft-fail by contract**:
 * called (fire-and-forget) from the ingest path, so it never throws, failures go
 * to Sentry and flip the installation to `error` for the UI.
 */
export async function dispatchRunStarted(input: { run: Run; project: Project }): Promise<void> {
  const { run, project } = input;
  const orgId = project.orgId;
  try {
    if (!run.commitSha) return;
    const installation = await gate(run, orgId);
    if (!installation || !installation.postChecks) return;

    const octokit = await getInstallationOctokit(installation.installationId);
    const checkRunId = await createCheckRun(octokit, run.repository!, {
      name: checkName(project.name),
      headSha: run.commitSha,
      status: 'in_progress',
      detailsUrl: runWebUrl(orgId, project.id, run.id),
      output: { title: 'Tests running…', summary: 'Nijam is recording this run.' },
    });
    const dataDb = await getDataDb(orgId);
    await dataDb
      .update(runs)
      .set({ githubCheckRunId: checkRunId, updatedAt: new Date() })
      .where(eq(runs.id, run.id));
    if (installation.status === 'error') await clearInstallationError(orgId);
  } catch (err) {
    console.error('[nijam] github check (start) failed', err);
    Sentry.captureException(err);
    try {
      await markInstallationError(orgId, err instanceof Error ? err.message : String(err));
    } catch {
      // best-effort
    }
  }
}

/**
 * Complete the PR check (green = pass/flaky, red = fail) and upsert the sticky PR
 * comment when a run finalizes. **Soft-fail by contract**, runs alongside the
 * Slack dispatch in run-completion; never affects ingestion.
 */
export async function dispatchRunFinalized(input: {
  run: Run & { project: Project };
  counts: RunCounts;
  finishedAt: Date;
}): Promise<void> {
  const { run, counts, finishedAt } = input;
  const orgId = run.project.orgId;
  const dataDb = await getDataDb(orgId);
  try {
    const installation = await gate(run, orgId);
    if (!installation) return;

    const status: RunDisplayStatus =
      counts.failed > 0 ? 'failed' : counts.flaky > 0 ? 'flaky' : 'passed';
    const durationSec = Math.max(
      0,
      Math.round((finishedAt.getTime() - run.startedAt.getTime()) / 1000),
    );
    const outcome: RunOutcome = {
      status,
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      skipped: counts.skipped,
      total: counts.total,
      durationSec,
      runUrl: runWebUrl(orgId, run.project.id, run.id),
      projectName: run.project.name,
      framework: run.project.testFramework,
      branch: run.branch,
      commitSha: run.commitSha,
    };

    // Skip entirely if there's nothing to do, don't mint a token (or risk tripping
    // the error state) for nothing.
    const needsCheck =
      Boolean(run.githubCheckRunId) || (installation.postChecks && Boolean(run.commitSha));
    const needsComment = installation.postComments && Boolean(run.prNumber);
    if (!needsCheck && !needsComment) return;

    const octokit = await getInstallationOctokit(installation.installationId);

    // 1) Check conclusion. Always conclude an already-open check (even if postChecks
    //    was toggled off mid-run, so it never sticks on "in progress"); only CREATE a
    //    fresh completed check when posting checks is on (e.g. installed mid-run).
    if (needsCheck) {
      const output = checkOutput(outcome);
      const conclusion = conclusionFor(status);
      if (run.githubCheckRunId) {
        await updateCheckRun(octokit, run.repository!, run.githubCheckRunId, {
          conclusion,
          output,
          detailsUrl: outcome.runUrl,
        });
      } else if (installation.postChecks && run.commitSha) {
        await createCheckRun(octokit, run.repository!, {
          name: checkName(run.project.name),
          headSha: run.commitSha,
          status: 'completed',
          conclusion,
          output,
          detailsUrl: outcome.runUrl,
        });
      }
    }

    // 2) Sticky PR comment, update the prior run's comment for this PR, else post new.
    if (installation.postComments && run.prNumber) {
      const body = buildComment(outcome);
      const existingId = await stickyCommentId(dataDb, run.projectId, run.prNumber, run.id);
      let commentId = existingId;
      if (existingId) {
        await updateIssueComment(octokit, run.repository!, existingId, body);
      } else {
        commentId = await createIssueComment(octokit, run.repository!, run.prNumber, body);
      }
      await dataDb
        .update(runs)
        .set({ githubCommentId: commentId, updatedAt: new Date() })
        .where(eq(runs.id, run.id));
    }

    if (installation.status === 'error') await clearInstallationError(orgId);
  } catch (err) {
    console.error('[nijam] github dispatch (finalize) failed', err);
    Sentry.captureException(err);
    try {
      await markInstallationError(orgId, err instanceof Error ? err.message : String(err));
    } catch {
      // best-effort
    }
  }
}

/** The most recent prior run's comment id for this (project, PR), the sticky target. */
async function stickyCommentId(
  dataDb: Db,
  projectId: string,
  prNumber: number,
  currentRunId: string,
): Promise<string | null> {
  const row = await dataDb.query.runs.findFirst({
    where: and(
      eq(runs.projectId, projectId),
      eq(runs.prNumber, prNumber),
      isNotNull(runs.githubCommentId),
      ne(runs.id, currentRunId),
    ),
    orderBy: [desc(runs.createdAt)],
    columns: { githubCommentId: true },
  });
  return row?.githubCommentId ?? null;
}
