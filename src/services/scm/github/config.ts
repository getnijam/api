import { eq } from 'drizzle-orm';
import { db } from '../../../db/client.js';
import { getDataDb, resolveOrgForProject } from '../../../db/data-db.js';
import {
  githubInstallations,
  githubInstallationOwners,
  projectGithubSettings,
} from '../../../db/schema/index.js';
import type {
  GithubInstallation,
  GithubInstallationOwner,
  ProjectGithubSetting,
} from '../../../db/schema/index.js';

// GitHub installation + per-project settings are testing-operations data (they live
// in the org's data DB, the tenant DB under BYOC). Org-anchored helpers resolve that
// data DB internally so callers stay unchanged. See plans/BYOC_PLAN.md.

/** The org's GitHub App installation row, or null when not connected. */
export async function getOrgInstallation(orgId: string): Promise<GithubInstallation | null> {
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.githubInstallations.findFirst({
    where: eq(githubInstallations.orgId, orgId),
  });
  return row ?? null;
}

/**
 * Which org (if any) has claimed a given GitHub installation id. Used by the setup
 * callback to refuse linking an installation already bound to another org (anti
 * cross-tenant hijack). This is a GLOBAL lookup with no org anchor, so it cannot be
 * routed to a single tenant DB; it reads the control-side `github_installation_owners`
 * index (written on connect, removed on disconnect). See plans/BYOC_PLAN.md.
 */
export async function getInstallationByGithubId(
  installationId: string,
): Promise<GithubInstallationOwner | null> {
  const row = await db.query.githubInstallationOwners.findFirst({
    where: eq(githubInstallationOwners.installationId, installationId),
  });
  return row ?? null;
}

/** Claim an installation id for an org in the control-side ownership index (on connect). */
export async function recordInstallationOwner(
  installationId: string,
  orgId: string,
): Promise<void> {
  await db
    .insert(githubInstallationOwners)
    .values({ installationId, orgId })
    .onConflictDoUpdate({ target: githubInstallationOwners.installationId, set: { orgId } });
}

/** Release an org's installation-ownership claims (on disconnect). */
export async function clearInstallationOwner(orgId: string): Promise<void> {
  await db.delete(githubInstallationOwners).where(eq(githubInstallationOwners.orgId, orgId));
}

/** A project's GitHub override row, or null (inherit the org default). */
export async function getProjectGithubSetting(
  projectId: string,
): Promise<ProjectGithubSetting | null> {
  const orgId = await resolveOrgForProject(projectId);
  if (!orgId) return null;
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.projectGithubSettings.findFirst({
    where: eq(projectGithubSettings.projectId, projectId),
  });
  return row ?? null;
}

/** Mark an installation unhealthy (API failure) so the UI can prompt a reconnect. */
export async function markInstallationError(orgId: string, message: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(githubInstallations)
    .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
    .where(eq(githubInstallations.orgId, orgId));
}

/** Clear the error state after a successful API call. */
export async function clearInstallationError(orgId: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(githubInstallations)
    .set({ status: 'connected', lastError: null, updatedAt: new Date() })
    .where(eq(githubInstallations.orgId, orgId));
}
