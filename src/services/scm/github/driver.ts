import { eq } from 'drizzle-orm';
import { getDataDb } from '../../../db/data-db.js';
import { runs } from '../../../db/schema/index.js';
import { runWebUrl, statusName } from '../format.js';
import { stickyCommentId } from '../sticky.js';
import type { FinalizedContext, ScmDriver, StartedContext } from '../types.js';
import { githubConfigured, getInstallationOctokit } from './app.js';
import { createCheckRun, createIssueComment, updateCheckRun, updateIssueComment } from './api.js';
import {
  clearInstallationError,
  getOrgInstallation,
  getProjectGithubSetting,
  markInstallationError,
} from './config.js';
import { buildComment, checkOutput, conclusionFor } from './message.js';

/**
 * The GitHub half of the SCM seam: a Checks-API run posted in-progress when a run
 * starts on a PR and concluded green (pass/flaky) or red (fail) on finalize, plus a
 * sticky PR comment updated in place each run. Gating, soft-fail, and the health flip
 * all live in `../dispatch.ts`; this file is only the GitHub calls.
 */
export const githubDriver: ScmDriver = {
  provider: 'github',

  configured: githubConfigured,

  async connection(orgId) {
    const installation = await getOrgInstallation(orgId);
    if (!installation) return null;
    return {
      provider: 'github',
      orgId,
      postChecks: installation.postChecks,
      postComments: installation.postComments,
      status: installation.status,
    };
  },

  async projectSetting(projectId) {
    const setting = await getProjectGithubSetting(projectId);
    return setting ? { enabled: setting.enabled, branches: setting.branches } : null;
  },

  async onRunStarted({ run, project }: StartedContext) {
    const installation = await getOrgInstallation(project.orgId);
    if (!installation) return false;

    const octokit = await getInstallationOctokit(installation.installationId);
    const checkRunId = await createCheckRun(octokit, run.repository!, {
      name: statusName(project.name),
      headSha: run.commitSha!,
      status: 'in_progress',
      detailsUrl: runWebUrl(project.orgId, project.id, run.id),
      output: { title: 'Tests running…', summary: 'Nijam is recording this run.' },
    });

    const dataDb = await getDataDb(project.orgId);
    await dataDb
      .update(runs)
      .set({ githubCheckRunId: checkRunId, updatedAt: new Date() })
      .where(eq(runs.id, run.id));
    return true;
  },

  async onRunFinalized({ run, connection, outcome }: FinalizedContext) {
    const orgId = run.project.orgId;
    const installation = await getOrgInstallation(orgId);
    if (!installation) return false;

    // Skip entirely if there's nothing to do: don't mint a token (or risk tripping
    // the error state) for nothing.
    const needsCheck =
      Boolean(run.githubCheckRunId) || (connection.postChecks && Boolean(run.commitSha));
    const needsComment = connection.postComments && Boolean(run.prNumber);
    if (!needsCheck && !needsComment) return false;

    const dataDb = await getDataDb(orgId);
    const octokit = await getInstallationOctokit(installation.installationId);

    // 1) Check conclusion. Always conclude an already-open check (even if postChecks
    //    was toggled off mid-run, so it never sticks on "in progress"); only CREATE a
    //    fresh completed check when posting checks is on (e.g. installed mid-run).
    if (needsCheck) {
      const output = checkOutput(outcome);
      const conclusion = conclusionFor(outcome.status);
      if (run.githubCheckRunId) {
        await updateCheckRun(octokit, run.repository!, run.githubCheckRunId, {
          conclusion,
          output,
          detailsUrl: outcome.runUrl,
        });
      } else if (connection.postChecks && run.commitSha) {
        await createCheckRun(octokit, run.repository!, {
          name: statusName(run.project.name),
          headSha: run.commitSha,
          status: 'completed',
          conclusion,
          output,
          detailsUrl: outcome.runUrl,
        });
      }
    }

    // 2) Sticky PR comment: update the prior run's comment for this PR, else post new.
    if (needsComment && run.prNumber) {
      const body = buildComment(outcome);
      const existingId = await stickyCommentId(
        dataDb,
        runs.githubCommentId,
        run.projectId,
        run.prNumber,
        run.id,
      );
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

    return true;
  },

  markError: markInstallationError,
  clearError: clearInstallationError,
};
