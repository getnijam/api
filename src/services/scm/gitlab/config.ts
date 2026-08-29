import { eq } from 'drizzle-orm';
import { getDataDb, resolveOrgForProject } from '../../../db/data-db.js';
import { gitlabConnections, projectGitlabSettings } from '../../../db/schema/index.js';
import type { GitlabConnection, ProjectGitlabSetting } from '../../../db/schema/index.js';
import { HttpError } from '../../../lib/errors.js';

/**
 * GitLab OAuth app config + the connection/settings reads. Lazy + env-gated like
 * `getSlackConfig()` / `getGitHubConfig()`: unset env = 503 GITLAB_NOT_CONFIGURED and
 * the feature is fully inert. gitlab.com only, by design (plans/GITLAB_PLAN.md #2):
 * an OAuth application belongs to one instance, so a self-managed host could not
 * reuse ours anyway.
 */
export const GITLAB_HOST = 'https://gitlab.com';

/**
 * The only scope that can write a commit status or a merge-request note. GitLab has
 * no narrower write scope (`write_repository` is git-only, `read_api` cannot post),
 * so this grants full API access as the authorizing user. Said plainly on the connect
 * screen and in the docs rather than buried.
 */
export const GITLAB_SCOPE = 'api';

export interface GitlabConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export function getGitlabConfig(): GitlabConfig {
  const clientId = process.env.GITLAB_CLIENT_ID;
  const clientSecret = process.env.GITLAB_CLIENT_SECRET;
  // A connection is useless without the key that encrypts its tokens.
  const encryptionKey = process.env.SECRET_ENCRYPTION_KEY ?? process.env.SLACK_TOKEN_ENCRYPTION_KEY;
  if (!clientId || !clientSecret || !encryptionKey) {
    throw new HttpError(503, 'GITLAB_NOT_CONFIGURED');
  }
  const apiBase = (process.env.API_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
  return { clientId, clientSecret, redirectUri: `${apiBase}/v1/integrations/gitlab/callback` };
}

/** Cheap boolean check for status surfaces (never throws). */
export function gitlabConfigured(): boolean {
  return Boolean(
    process.env.GITLAB_CLIENT_ID &&
      process.env.GITLAB_CLIENT_SECRET &&
      (process.env.SECRET_ENCRYPTION_KEY ?? process.env.SLACK_TOKEN_ENCRYPTION_KEY),
  );
}

// The connection + per-project settings are testing-operations data (they live in the
// org's data DB, the tenant DB under BYOC). Org-anchored helpers resolve that data DB
// internally so callers stay unchanged. See plans/BYOC_PLAN.md.

/** The org's GitLab connection row, or null when not connected. */
export async function getOrgConnection(orgId: string): Promise<GitlabConnection | null> {
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.gitlabConnections.findFirst({
    where: eq(gitlabConnections.orgId, orgId),
  });
  return row ?? null;
}

/** A project's GitLab override row, or null (inherit the org default). */
export async function getProjectGitlabSetting(
  projectId: string,
): Promise<ProjectGitlabSetting | null> {
  const orgId = await resolveOrgForProject(projectId);
  if (!orgId) return null;
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.projectGitlabSettings.findFirst({
    where: eq(projectGitlabSettings.projectId, projectId),
  });
  return row ?? null;
}

/** Mark a connection unhealthy (API failure or revoked consent) so the UI prompts a reconnect. */
export async function markConnectionError(orgId: string, message: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(gitlabConnections)
    .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
    .where(eq(gitlabConnections.orgId, orgId));
}

/** Clear the error state after a successful API call. */
export async function clearConnectionError(orgId: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(gitlabConnections)
    .set({ status: 'connected', lastError: null, updatedAt: new Date() })
    .where(eq(gitlabConnections.orgId, orgId));
}
