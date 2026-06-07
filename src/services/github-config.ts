import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { githubInstallations, projectGithubSettings } from '../db/schema/index.js';
import type { GithubInstallation, ProjectGithubSetting } from '../db/schema/index.js';

/** The org's GitHub App installation row, or null when not connected. */
export async function getOrgInstallation(orgId: string): Promise<GithubInstallation | null> {
  const row = await db.query.githubInstallations.findFirst({
    where: eq(githubInstallations.orgId, orgId),
  });
  return row ?? null;
}

/**
 * Find any org that has claimed a given GitHub installation id. Used by the setup
 * callback to refuse linking an installation that's already bound to another org
 * (anti cross-tenant hijack).
 */
export async function getInstallationByGithubId(
  installationId: string,
): Promise<GithubInstallation | null> {
  const row = await db.query.githubInstallations.findFirst({
    where: eq(githubInstallations.installationId, installationId),
  });
  return row ?? null;
}

/** A project's GitHub override row, or null (inherit the org default). */
export async function getProjectGithubSetting(
  projectId: string,
): Promise<ProjectGithubSetting | null> {
  const row = await db.query.projectGithubSettings.findFirst({
    where: eq(projectGithubSettings.projectId, projectId),
  });
  return row ?? null;
}

/** Mark an installation unhealthy (API failure) so the UI can prompt a reconnect. */
export async function markInstallationError(orgId: string, message: string): Promise<void> {
  await db
    .update(githubInstallations)
    .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
    .where(eq(githubInstallations.orgId, orgId));
}

/** Clear the error state after a successful API call. */
export async function clearInstallationError(orgId: string): Promise<void> {
  await db
    .update(githubInstallations)
    .set({ status: 'connected', lastError: null, updatedAt: new Date() })
    .where(eq(githubInstallations.orgId, orgId));
}
