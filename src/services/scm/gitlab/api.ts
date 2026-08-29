import { HttpError } from '../../../lib/errors.js';
import { GITLAB_HOST } from './config.js';
import { GITLAB_TIMEOUT_MS } from './oauth.js';
import { GitlabUnauthorized } from './token.js';

/**
 * The GitLab REST calls this integration needs, on global `fetch` (no SDK, mirroring
 * `services/slack.ts`). A project is addressed by its URL-encoded path, which is
 * exactly what the reporter already sends as `run.repository` (`CI_PROJECT_PATH`).
 */

export type CommitStatusState = 'running' | 'success' | 'failed';

const encodeProject = (path: string): string => encodeURIComponent(path);

async function call(
  token: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>,
): Promise<{ status: number; data: unknown }> {
  const res = await fetch(`${GITLAB_HOST}/api/v4${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(GITLAB_TIMEOUT_MS),
  });
  // 401 is the refresh signal, handled by withGitlabToken, never a health failure.
  if (res.status === 401) throw new GitlabUnauthorized();
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function expectOk(
  token: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: Record<string, unknown>,
): Promise<unknown> {
  const { status, data } = await call(token, method, path, body);
  if (status >= 400) {
    const message = (data as { message?: unknown; error?: unknown } | null)?.message;
    throw new HttpError(502, 'GITLAB_API_ERROR', {
      details: { status, detail: typeof message === 'string' ? message : `HTTP ${status}` },
    });
  }
  return data;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Set the pipeline status on a commit. GitLab keys statuses by `(sha, name)`, so
 * there is no create-then-update pair as on GitHub's Checks API: posting again with
 * the same name transitions the existing status.
 *
 * Two benign responses that must NOT flip the connection to `error`:
 *  - **409**, another update is in flight for this sha/ref (two shards finalizing at
 *    once). Retried once, then dropped.
 *  - **400**, an invalid transition, which is what a repeat of the same state looks
 *    like (posting `running` over `running`). Nothing to do.
 */
export async function setCommitStatus(
  token: string,
  projectPath: string,
  sha: string,
  input: { state: CommitStatusState; name: string; targetUrl: string; description: string; ref?: string | null },
): Promise<void> {
  const body: Record<string, unknown> = {
    state: input.state,
    name: input.name,
    target_url: input.targetUrl,
    // GitLab caps the description at 255 characters (GitHub's check output has no
    // such limit, so the shared builder can exceed it).
    description: input.description.slice(0, 255),
    ...(input.ref ? { ref: input.ref } : {}),
  };
  const path = `/projects/${encodeProject(projectPath)}/statuses/${encodeURIComponent(sha)}`;

  let { status, data } = await call(token, 'POST', path, body);
  if (status === 409) {
    await sleep(500);
    ({ status, data } = await call(token, 'POST', path, body));
  }
  if (status === 409 || status === 400) return; // benign, see above
  if (status >= 400) {
    const message = (data as { message?: unknown } | null)?.message;
    throw new HttpError(502, 'GITLAB_API_ERROR', {
      details: { status, detail: typeof message === 'string' ? message : `HTTP ${status}` },
    });
  }
}

/** Post a new note on a merge request. Returns its id (as text). */
export async function createMergeRequestNote(
  token: string,
  projectPath: string,
  mrIid: number,
  body: string,
): Promise<string> {
  const data = await expectOk(
    token,
    'POST',
    `/projects/${encodeProject(projectPath)}/merge_requests/${mrIid}/notes`,
    { body },
  );
  return String((data as { id?: number }).id ?? '');
}

/** Edit an existing merge-request note in place (the sticky note). */
export async function updateMergeRequestNote(
  token: string,
  projectPath: string,
  mrIid: number,
  noteId: string,
  body: string,
): Promise<void> {
  await expectOk(
    token,
    'PUT',
    `/projects/${encodeProject(projectPath)}/merge_requests/${mrIid}/notes/${noteId}`,
    { body },
  );
}

/** Projects the connected user is a member of, for display in the settings UI. */
export async function listProjects(token: string): Promise<string[]> {
  const data = await expectOk(
    token,
    'GET',
    '/projects?membership=true&simple=true&order_by=last_activity_at&per_page=100',
  );
  if (!Array.isArray(data)) return [];
  return data
    .map((p) => (p as { path_with_namespace?: unknown }).path_with_namespace)
    .filter((p): p is string => typeof p === 'string');
}
