import { eq } from 'drizzle-orm';
import { getDataDb, resolveOrgForProject } from '../db/data-db.js';
import { slackIntegrations, projectSlackSettings } from '../db/schema/index.js';
import type { SlackIntegration, ProjectSlackSetting } from '../db/schema/index.js';
import { decryptSecret } from '../lib/crypto.js';

// Slack integration + per-project settings are testing-operations data (they live in
// the org's data DB, the tenant DB under BYOC). Each helper resolves the org's data DB
// internally so callers (dispatch + integration routes) stay unchanged. See plans/BYOC_PLAN.md.

/** The org's Slack connection row, or null when not connected. */
export async function getOrgIntegration(orgId: string): Promise<SlackIntegration | null> {
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.slackIntegrations.findFirst({
    where: eq(slackIntegrations.orgId, orgId),
  });
  return row ?? null;
}

/** The project's Slack override row, or null when unset (or the project is unknown). */
export async function getProjectSetting(projectId: string): Promise<ProjectSlackSetting | null> {
  const orgId = await resolveOrgForProject(projectId);
  if (!orgId) return null;
  const dataDb = await getDataDb(orgId);
  const row = await dataDb.query.projectSlackSettings.findFirst({
    where: eq(projectSlackSettings.projectId, projectId),
  });
  return row ?? null;
}

/** Decrypt the stored bot token for server-side Slack calls. Never expose the result. */
export function decryptBotToken(row: SlackIntegration): string {
  return decryptSecret(row.botTokenEncrypted);
}

/** Mark a connection unhealthy (post/auth failure) so the UI can prompt a reconnect. */
export async function markIntegrationError(orgId: string, message: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(slackIntegrations)
    .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
    .where(eq(slackIntegrations.orgId, orgId));
}

/** Clear the error state after a successful post (only writes when currently in error). */
export async function clearIntegrationError(orgId: string): Promise<void> {
  const dataDb = await getDataDb(orgId);
  await dataDb
    .update(slackIntegrations)
    .set({ status: 'connected', lastError: null, updatedAt: new Date() })
    .where(eq(slackIntegrations.orgId, orgId));
}
