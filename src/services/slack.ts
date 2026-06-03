import { HttpError } from '../lib/errors.js';

// Slack Web API client built on global `fetch` — no SDK dependency (the API stays
// lean, mirroring the reporter's zero-dep ethos). Importing this module has no
// side effects; config is read lazily so the server boots without Slack set up.

// Bot scopes requested at install. chat:write.public lets the bot post to public
// channels it hasn't been invited to; groups:read covers private channels it's in.
const SCOPES = ['chat:write', 'chat:write.public', 'channels:read', 'groups:read', 'team:read'];

// Bound every outbound Slack call so a slow/hung Slack can never stall the request
// that triggered it (notably the reporter's finalize call).
const SLACK_TIMEOUT_MS = 8000;

export interface SlackConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/**
 * Lazily resolve Slack app config. Throws 503 `SLACK_NOT_CONFIGURED` when unset,
 * so the whole feature is inert (and local dev unaffected) until the founder adds
 * the env — mirrors `getPolar()` in services/polar.ts. We also require the token
 * encryption key here since a connection is useless without it.
 */
export function getSlackConfig(): SlackConfig {
  const clientId = process.env.SLACK_CLIENT_ID;
  const clientSecret = process.env.SLACK_CLIENT_SECRET;
  if (!clientId || !clientSecret || !process.env.SLACK_TOKEN_ENCRYPTION_KEY) {
    throw new HttpError(503, 'SLACK_NOT_CONFIGURED');
  }
  const apiBase = (process.env.API_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
  return { clientId, clientSecret, redirectUri: `${apiBase}/v1/integrations/slack/callback` };
}

/** Whether the Slack feature is configured at all (cheap, no throw) — for status surfaces. */
export function slackConfigured(): boolean {
  return Boolean(
    process.env.SLACK_CLIENT_ID &&
      process.env.SLACK_CLIENT_SECRET &&
      process.env.SLACK_TOKEN_ENCRYPTION_KEY,
  );
}

/** The Slack OAuth consent URL to redirect the admin to (state is our signed token). */
export function buildInstallUrl(state: string): string {
  const cfg = getSlackConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    scope: SCOPES.join(','),
    redirect_uri: cfg.redirectUri,
    state,
  });
  return `https://slack.com/oauth/v2/authorize?${params.toString()}`;
}

export interface SlackInstall {
  botToken: string;
  botUserId: string;
  teamId: string;
  teamName: string;
}

interface OAuthAccessResponse {
  ok: boolean;
  error?: string;
  access_token?: string;
  bot_user_id?: string;
  team?: { id?: string; name?: string };
}

/** Exchange the OAuth `code` for a bot token + workspace identity. */
export async function exchangeCode(code: string): Promise<SlackInstall> {
  const cfg = getSlackConfig();
  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    code,
    redirect_uri: cfg.redirectUri,
  });
  const res = await fetch('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
  const json = (await res.json()) as OAuthAccessResponse;
  if (!json.ok || !json.access_token || !json.bot_user_id || !json.team?.id) {
    throw new HttpError(502, 'SLACK_AUTH_FAILED', {
      details: json.error ? { slackError: json.error } : undefined,
    });
  }
  return {
    botToken: json.access_token,
    botUserId: json.bot_user_id,
    teamId: json.team.id,
    teamName: json.team.name ?? 'Slack workspace',
  };
}

export interface SlackChannel {
  id: string;
  name: string;
  isPrivate: boolean;
}

interface ConversationsListResponse {
  ok: boolean;
  error?: string;
  channels?: Array<{ id: string; name: string; is_private?: boolean }>;
  response_metadata?: { next_cursor?: string };
}

/**
 * List channels the bot can post to (public + private it's in), newest API page
 * first. Paginates Slack's cursor up to a sane cap so the picker stays responsive.
 */
export async function listChannels(botToken: string): Promise<SlackChannel[]> {
  const out: SlackChannel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 10; page++) {
    const params = new URLSearchParams({
      types: 'public_channel,private_channel',
      exclude_archived: 'true',
      limit: '200',
    });
    if (cursor) params.set('cursor', cursor);
    const res = await fetch(`https://slack.com/api/conversations.list?${params.toString()}`, {
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    const json = (await res.json()) as ConversationsListResponse;
    if (!json.ok) throw new HttpError(502, 'SLACK_API_ERROR', { details: { slackError: json.error } });
    for (const ch of json.channels ?? []) {
      out.push({ id: ch.id, name: ch.name, isPrivate: Boolean(ch.is_private) });
    }
    cursor = json.response_metadata?.next_cursor || undefined;
    if (!cursor) break;
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

interface PostMessageResponse {
  ok: boolean;
  error?: string;
  ts?: string;
}

/** A Slack message payload — Block Kit (`blocks`) or classic colored `attachments`. */
export interface SlackMessagePayload {
  text: string; // fallback / notification preview (required by Slack)
  blocks?: unknown[];
  attachments?: unknown[];
}

/** Post a message. Throws `SLACK_API_ERROR` on a Slack-level failure (caller soft-fails). */
export async function postMessage(
  botToken: string,
  channel: string,
  message: SlackMessagePayload,
): Promise<void> {
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Authorization: `Bearer ${botToken}`,
    },
    body: JSON.stringify({
      channel,
      text: message.text,
      blocks: message.blocks,
      attachments: message.attachments,
      unfurl_links: false,
      unfurl_media: false,
    }),
    signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
  });
  const json = (await res.json()) as PostMessageResponse;
  if (!json.ok) throw new HttpError(502, 'SLACK_API_ERROR', { details: { slackError: json.error } });
}

/** Best-effort token revocation on disconnect. Never throws. */
export async function revokeToken(botToken: string): Promise<void> {
  try {
    await fetch('https://slack.com/api/auth.revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
  } catch {
    // Revocation is courtesy cleanup; the row is deleted regardless.
  }
}
