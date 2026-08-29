import { eq } from 'drizzle-orm';
import { getDataDb } from '../../../db/data-db.js';
import { runs } from '../../../db/schema/index.js';
import { runWebUrl, statusName } from '../format.js';
import { stickyCommentId } from '../sticky.js';
import type { FinalizedContext, ScmDriver, StartedContext } from '../types.js';
import { createMergeRequestNote, setCommitStatus, updateMergeRequestNote } from './api.js';
import {
  clearConnectionError,
  getOrgConnection,
  getProjectGitlabSetting,
  gitlabConfigured,
  markConnectionError,
} from './config.js';
import { buildNote, stateFor, statusDescription } from './message.js';
import { withGitlabToken } from './token.js';

/**
 * The GitLab half of the SCM seam: a `running` commit status when a run starts on a
 * merge request, resolved to `success` (pass/flaky) or `failed` on finalize, plus a
 * sticky MR note updated in place each run. Gating, soft-fail, and the health flip
 * live in `../dispatch.ts`; this file is only the GitLab calls.
 *
 * Unlike GitHub there is no id to store for the status: GitLab keys statuses by
 * (sha, name), so finalize simply posts the same name again.
 */
export const gitlabDriver: ScmDriver = {
  provider: 'gitlab',

  configured: gitlabConfigured,

  async connection(orgId) {
    const connection = await getOrgConnection(orgId);
    if (!connection) return null;
    return {
      provider: 'gitlab',
      orgId,
      postChecks: connection.postStatuses,
      postComments: connection.postComments,
      status: connection.status,
    };
  },

  async projectSetting(projectId) {
    const setting = await getProjectGitlabSetting(projectId);
    return setting ? { enabled: setting.enabled, branches: setting.branches } : null;
  },

  async onRunStarted({ run, project }: StartedContext) {
    await withGitlabToken(project.orgId, (token) =>
      setCommitStatus(token, run.repository!, run.commitSha!, {
        state: 'running',
        name: statusName(project.name),
        targetUrl: runWebUrl(project.orgId, project.id, run.id),
        description: 'Nijam is recording this run.',
        ref: run.branch,
      }),
    );
    return true;
  },

  async onRunFinalized({ run, connection, outcome }: FinalizedContext) {
    const orgId = run.project.orgId;
    const needsStatus = connection.postChecks && Boolean(run.commitSha);
    const needsNote = connection.postComments && Boolean(run.prNumber);
    if (!needsStatus && !needsNote) return false;

    const dataDb = await getDataDb(orgId);

    await withGitlabToken(orgId, async (token) => {
      // 1) Conclude the commit status. Nothing to update: re-posting the same name
      //    transitions whatever `running` status the start dispatch left behind.
      if (needsStatus && run.commitSha) {
        await setCommitStatus(token, run.repository!, run.commitSha, {
          state: stateFor(outcome.status),
          name: statusName(run.project.name),
          targetUrl: outcome.runUrl,
          description: statusDescription(outcome),
          ref: run.branch,
        });
      }

      // 2) Sticky MR note: edit the prior run's note for this MR, else post a new one.
      if (needsNote && run.prNumber) {
        const body = buildNote(outcome);
        const existingId = await stickyCommentId(
          dataDb,
          runs.gitlabNoteId,
          run.projectId,
          run.prNumber,
          run.id,
        );
        let noteId = existingId;
        if (existingId) {
          await updateMergeRequestNote(token, run.repository!, run.prNumber, existingId, body);
        } else {
          noteId = await createMergeRequestNote(token, run.repository!, run.prNumber, body);
        }
        await dataDb
          .update(runs)
          .set({ gitlabNoteId: noteId, updatedAt: new Date() })
          .where(eq(runs.id, run.id));
      }
    });

    return true;
  },

  markError: markConnectionError,
  clearError: clearConnectionError,
};
