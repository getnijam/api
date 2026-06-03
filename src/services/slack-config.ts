import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { slackIntegrations, projectSlackSettings } from '../db/schema/index.js';
import type { SlackIntegration, ProjectSlackSetting } from '../db/schema/index.js';
import { decryptSecret } from '../lib/crypto.js';

/** The org's Slack connection row, or null when not connected. */
export async function getOrgIntegration(orgId: string): Promise<SlackIntegration | null> {
  const row = await db.query.slackIntegrations.findFirst({
    where: eq(slackIntegrations.orgId, orgId),
  });
  return row ?? null;
}

/** The org's connection, throwing 404-style absence to the caller's discretion. */
export async function getProjectSetting(projectId: string): Promise<ProjectSlackSetting | null> {
  const row = await db.query.projectSlackSettings.findFirst({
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
  await db
    .update(slackIntegrations)
    .set({ status: 'error', lastError: message.slice(0, 500), updatedAt: new Date() })
    .where(eq(slackIntegrations.orgId, orgId));
}

/** Clear the error state after a successful post (only writes when currently in error). */
export async function clearIntegrationError(orgId: string): Promise<void> {
  await db
    .update(slackIntegrations)
    .set({ status: 'connected', lastError: null, updatedAt: new Date() })
    .where(eq(slackIntegrations.orgId, orgId));
}
