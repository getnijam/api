import type { Octokit } from 'octokit';

/**
 * Thin helpers over the GitHub REST API via an installation-scoped Octokit
 * (`getInstallationOctokit()`). Octokit handles auth, rate-limit retries, and
 * pagination; we keep just the few calls the integration needs.
 */
function splitRepo(full: string): { owner: string; repo: string } {
  const [owner, repo] = full.split('/');
  return { owner: owner ?? '', repo: repo ?? '' };
}

export type CheckConclusion = 'success' | 'failure' | 'neutral';
export interface CheckOutput {
  title: string;
  summary: string;
}

/** Create a check run on a commit. Returns its id (as text). */
export async function createCheckRun(
  octokit: Octokit,
  repoFull: string,
  input: {
    name: string;
    headSha: string;
    status: 'in_progress' | 'completed';
    conclusion?: CheckConclusion;
    detailsUrl?: string;
    output?: CheckOutput;
  },
): Promise<string> {
  const { owner, repo } = splitRepo(repoFull);
  const { data } = await octokit.rest.checks.create({
    owner,
    repo,
    name: input.name,
    head_sha: input.headSha,
    status: input.status,
    ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
    ...(input.status === 'in_progress' ? { started_at: new Date().toISOString() } : {}),
    ...(input.conclusion ? { conclusion: input.conclusion, completed_at: new Date().toISOString() } : {}),
    ...(input.output ? { output: input.output } : {}),
  });
  return String(data.id);
}

/** Complete an existing check run (green/red). */
export async function updateCheckRun(
  octokit: Octokit,
  repoFull: string,
  checkRunId: string,
  input: { conclusion: CheckConclusion; detailsUrl?: string; output?: CheckOutput },
): Promise<void> {
  const { owner, repo } = splitRepo(repoFull);
  await octokit.rest.checks.update({
    owner,
    repo,
    check_run_id: Number(checkRunId),
    status: 'completed',
    conclusion: input.conclusion,
    completed_at: new Date().toISOString(),
    ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
    ...(input.output ? { output: input.output } : {}),
  });
}

/** Post a new comment on a PR (issue comments endpoint). Returns its id (as text). */
export async function createIssueComment(
  octokit: Octokit,
  repoFull: string,
  prNumber: number,
  body: string,
): Promise<string> {
  const { owner, repo } = splitRepo(repoFull);
  const { data } = await octokit.rest.issues.createComment({
    owner,
    repo,
    issue_number: prNumber,
    body,
  });
  return String(data.id);
}

/** Edit an existing PR comment in place (sticky comment). */
export async function updateIssueComment(
  octokit: Octokit,
  repoFull: string,
  commentId: string,
  body: string,
): Promise<void> {
  const { owner, repo } = splitRepo(repoFull);
  await octokit.rest.issues.updateComment({ owner, repo, comment_id: Number(commentId), body });
}

/** Repos this installation can access (auto-paginated) — for display in the settings UI. */
export async function listInstallationRepos(octokit: Octokit): Promise<string[]> {
  const repos = await octokit.paginate(octokit.rest.apps.listReposAccessibleToInstallation, {
    per_page: 100,
  });
  return repos.map((r) => r.full_name);
}
