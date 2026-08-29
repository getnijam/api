import { z } from '@hono/zod-openapi';
import type {
  SlackIntegration,
  ProjectSlackSetting,
  GithubInstallation,
  ProjectGithubSetting,
  GitlabConnection,
  ProjectGitlabSetting,
} from '../../db/schema/index.js';

export const TRIGGER_MODES = ['every', 'fail', 'failflaky', 'regression'] as const;
export const DETAIL_LEVELS = ['compact', 'full'] as const;
export const LAYOUTS = ['classic', 'blockkit'] as const;

const ChannelSchema = z.object({ id: z.string(), name: z.string() }).nullable();

// Public Slack-connection status for an org. CRITICAL: never includes the bot token.
export const SlackStatusResponse = z
  .object({
    /** Whether the Slack feature is configured on the server at all (env present). */
    configured: z.boolean(),
    connected: z.boolean(),
    status: z.enum(['connected', 'error']).nullable(),
    teamName: z.string().nullable(),
    defaultChannel: ChannelSchema,
    triggerMode: z.enum(TRIGGER_MODES),
    detailLevel: z.enum(DETAIL_LEVELS),
    layout: z.enum(LAYOUTS),
    connectedAt: z.string().datetime().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi('SlackStatusResponse');

export const SlackInstallUrlResponse = z
  .object({ url: z.string().url() })
  .openapi('SlackInstallUrlResponse');

export const UpdateSlackBody = z
  .object({
    defaultChannelId: z.string().min(1).max(64).optional(),
    defaultChannelName: z.string().min(1).max(120).optional(),
    triggerMode: z.enum(TRIGGER_MODES).optional(),
    detailLevel: z.enum(DETAIL_LEVELS).optional(),
    layout: z.enum(LAYOUTS).optional(),
  })
  .openapi('UpdateSlackBody');

export const SlackChannelsResponse = z
  .object({
    channels: z.array(z.object({ id: z.string(), name: z.string(), isPrivate: z.boolean() })),
  })
  .openapi('SlackChannelsResponse');

export const SlackOkResponse = z.object({ ok: z.literal(true) }).openapi('SlackOkResponse');

// Per-project routing override + the resolved effective channel.
export const ProjectSlackResponse = z
  .object({
    /** Whether the org has Slack connected (controls whether the project tab is actionable). */
    slackConnected: z.boolean(),
    orgDefaultChannel: ChannelSchema,
    enabled: z.boolean(),
    /** The override channel, or null = inherit the org default. */
    channel: ChannelSchema,
    /** Resolved channel actually used (override ?? org default). */
    effectiveChannel: ChannelSchema,
    /** Branch allow-list: post only for these branches. Empty = every branch. */
    branches: z.array(z.string()),
  })
  .openapi('ProjectSlackResponse');

export const UpdateProjectSlackBody = z
  .object({
    enabled: z.boolean(),
    channelId: z.string().min(1).max(64).nullable().optional(),
    channelName: z.string().min(1).max(120).nullable().optional(),
    /** Branch allow-list (exact branch names). Omitted/empty = post for every branch. */
    branches: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  })
  .openapi('UpdateProjectSlackBody');

function channelOf(id: string | null, name: string | null): { id: string; name: string } | null {
  return id ? { id, name: name ?? id } : null;
}

/** Serialize an org's Slack status, never touches the encrypted token. */
export function serializeSlackStatus(
  integration: SlackIntegration | null,
  configured: boolean,
  isAdmin: boolean,
): z.infer<typeof SlackStatusResponse> {
  if (!integration) {
    return {
      configured,
      connected: false,
      status: null,
      teamName: null,
      defaultChannel: null,
      triggerMode: 'failflaky',
      detailLevel: 'compact',
      layout: 'blockkit',
      connectedAt: null,
      lastError: null,
    };
  }
  return {
    configured,
    connected: true,
    status: integration.status,
    teamName: integration.slackTeamName,
    defaultChannel: channelOf(integration.defaultChannelId, integration.defaultChannelName),
    triggerMode: integration.triggerMode,
    detailLevel: integration.detailLevel,
    layout: integration.layout,
    connectedAt: integration.connectedAt.toISOString(),
    // The raw Slack error string is admin-only; members just see the 'error' status.
    lastError: isAdmin && integration.status === 'error' ? integration.lastError : null,
  };
}

export function serializeProjectSlack(
  setting: ProjectSlackSetting | null,
  integration: SlackIntegration | null,
): z.infer<typeof ProjectSlackResponse> {
  const orgDefault = integration
    ? channelOf(integration.defaultChannelId, integration.defaultChannelName)
    : null;
  const enabled = setting ? setting.enabled : true;
  const override = setting ? channelOf(setting.channelId, setting.channelName) : null;
  const effective = enabled ? (override ?? orgDefault) : null;
  return {
    slackConnected: Boolean(integration),
    orgDefaultChannel: orgDefault,
    enabled,
    channel: override,
    effectiveChannel: effective,
    branches: setting?.branches ?? [],
  };
}

// ---- GitHub ----

// Public GitHub-connection status for an org. No secret here, installation tokens
// are minted on demand and never stored, so there's nothing sensitive to omit.
export const GitHubStatusResponse = z
  .object({
    /** Whether the GitHub App is configured on the server at all (env present). */
    configured: z.boolean(),
    connected: z.boolean(),
    status: z.enum(['connected', 'error']).nullable(),
    /** The GitHub org/user the app is installed on. */
    accountLogin: z.string().nullable(),
    postChecks: z.boolean(),
    postComments: z.boolean(),
    connectedAt: z.string().datetime().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi('GitHubStatusResponse');

export const GitHubInstallUrlResponse = z
  .object({ url: z.string().url() })
  .openapi('GitHubInstallUrlResponse');

export const UpdateGitHubBody = z
  .object({
    postChecks: z.boolean().optional(),
    postComments: z.boolean().optional(),
  })
  .openapi('UpdateGitHubBody');

export const GitHubReposResponse = z
  .object({ repositories: z.array(z.string()) })
  .openapi('GitHubReposResponse');

export const GitHubOkResponse = z.object({ ok: z.literal(true) }).openapi('GitHubOkResponse');

// Per-project GitHub override.
export const ProjectGitHubResponse = z
  .object({
    /** Whether the org has the GitHub App installed (controls whether the tab is actionable). */
    githubConnected: z.boolean(),
    enabled: z.boolean(),
    /** Branch allow-list: post only for these branches. Empty = every branch. */
    branches: z.array(z.string()),
  })
  .openapi('ProjectGitHubResponse');

export const UpdateProjectGitHubBody = z
  .object({
    enabled: z.boolean(),
    /** Branch allow-list (exact branch names). Omitted/empty = post for every branch. */
    branches: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  })
  .openapi('UpdateProjectGitHubBody');

export function serializeGitHubStatus(
  installation: GithubInstallation | null,
  configured: boolean,
  isAdmin: boolean,
): z.infer<typeof GitHubStatusResponse> {
  if (!installation) {
    return {
      configured,
      connected: false,
      status: null,
      accountLogin: null,
      postChecks: true,
      postComments: true,
      connectedAt: null,
      lastError: null,
    };
  }
  return {
    configured,
    connected: true,
    status: installation.status,
    accountLogin: installation.accountLogin,
    postChecks: installation.postChecks,
    postComments: installation.postComments,
    connectedAt: installation.connectedAt.toISOString(),
    lastError: isAdmin && installation.status === 'error' ? installation.lastError : null,
  };
}

export function serializeProjectGitHub(
  setting: ProjectGithubSetting | null,
  installation: GithubInstallation | null,
): z.infer<typeof ProjectGitHubResponse> {
  return {
    githubConnected: Boolean(installation),
    enabled: setting ? setting.enabled : true,
    branches: setting?.branches ?? [],
  };
}

// ---- GitLab ----

// Public GitLab-connection status for an org. The stored OAuth tokens are NEVER
// serialized here (unlike GitHub there IS a secret to omit, so this matters).
export const GitLabStatusResponse = z
  .object({
    /** Whether the GitLab OAuth app is configured on the server at all (env present). */
    configured: z.boolean(),
    connected: z.boolean(),
    status: z.enum(['connected', 'error']).nullable(),
    /** The GitLab user whose consent we hold, shown as "Connected as @x". */
    gitlabUsername: z.string().nullable(),
    /** The commit-status toggle (GitLab's analogue of GitHub's postChecks). */
    postStatuses: z.boolean(),
    postComments: z.boolean(),
    connectedAt: z.string().datetime().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi('GitLabStatusResponse');

export const GitLabInstallUrlResponse = z
  .object({ url: z.string().url() })
  .openapi('GitLabInstallUrlResponse');

export const UpdateGitLabBody = z
  .object({
    postStatuses: z.boolean().optional(),
    postComments: z.boolean().optional(),
  })
  .openapi('UpdateGitLabBody');

export const GitLabProjectsResponse = z
  .object({ projects: z.array(z.string()) })
  .openapi('GitLabProjectsResponse');

export const GitLabOkResponse = z.object({ ok: z.literal(true) }).openapi('GitLabOkResponse');

// Per-project GitLab override.
export const ProjectGitLabResponse = z
  .object({
    /** Whether the org has GitLab connected (controls whether the panel is actionable). */
    gitlabConnected: z.boolean(),
    enabled: z.boolean(),
    /** Branch allow-list: post only for these branches. Empty = every branch. */
    branches: z.array(z.string()),
  })
  .openapi('ProjectGitLabResponse');

export const UpdateProjectGitLabBody = z
  .object({
    enabled: z.boolean(),
    /** Branch allow-list (exact branch names). Omitted/empty = post for every branch. */
    branches: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  })
  .openapi('UpdateProjectGitLabBody');

export function serializeGitLabStatus(
  connection: GitlabConnection | null,
  configured: boolean,
  isAdmin: boolean,
): z.infer<typeof GitLabStatusResponse> {
  if (!connection) {
    return {
      configured,
      connected: false,
      status: null,
      gitlabUsername: null,
      postStatuses: true,
      postComments: true,
      connectedAt: null,
      lastError: null,
    };
  }
  return {
    configured,
    connected: true,
    status: connection.status,
    gitlabUsername: connection.gitlabUsername,
    postStatuses: connection.postStatuses,
    postComments: connection.postComments,
    connectedAt: connection.connectedAt.toISOString(),
    lastError: isAdmin && connection.status === 'error' ? connection.lastError : null,
  };
}

export function serializeProjectGitLab(
  setting: ProjectGitlabSetting | null,
  connection: GitlabConnection | null,
): z.infer<typeof ProjectGitLabResponse> {
  return {
    gitlabConnected: Boolean(connection),
    enabled: setting ? setting.enabled : true,
    branches: setting?.branches ?? [],
  };
}

/** Trim the repo's standard web origin (no trailing slash). */
export function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}
