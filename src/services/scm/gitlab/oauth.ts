import { HttpError } from '../../../lib/errors.js';
import { GITLAB_HOST, GITLAB_SCOPE, getGitlabConfig } from './config.js';
import { codeChallenge, codeVerifier } from './state.js';

/**
 * The GitLab OAuth leg: consent URL, code exchange, refresh. Built on global `fetch`
 * with no SDK, mirroring `services/slack.ts` (the four calls this integration makes
 * do not justify a dependency).
 */

// Bound every outbound GitLab call so a slow instance can never stall the request
// that triggered it (notably the reporter's finalize call).
export const GITLAB_TIMEOUT_MS = 8000;

export interface GitlabTokens {
  accessToken: string;
  refreshToken: string;
}

export interface GitlabIdentity {
  id: string;
  username: string;
}

/** The GitLab consent URL to redirect the admin to (state is our signed token). */
export function buildAuthorizeUrl(state: string): string {
  const cfg = getGitlabConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    state,
    scope: GITLAB_SCOPE,
    code_challenge: codeChallenge(codeVerifier(state)),
    code_challenge_method: 'S256',
  });
  return `${GITLAB_HOST}/oauth/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  error?: string;
  error_description?: string;
}

async function tokenRequest(body: URLSearchParams, failure: 'auth' | 'refresh'): Promise<GitlabTokens> {
  const res = await fetch(`${GITLAB_HOST}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(GITLAB_TIMEOUT_MS),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || !data.access_token || !data.refresh_token) {
    const detail = data.error_description ?? data.error ?? `HTTP ${res.status}`;
    // A failed refresh means the consent is gone (revoked, or the refresh token was
    // already rotated away). That is a reconnect prompt, not a transient error.
    if (failure === 'refresh') throw new HttpError(401, 'GITLAB_REAUTH_REQUIRED', { details: { detail } });
    throw new HttpError(502, 'GITLAB_AUTH_FAILED', { details: { detail } });
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
}

/** Exchange the OAuth `code` for the token pair (PKCE verifier derived from `state`). */
export async function exchangeCode(code: string, state: string): Promise<GitlabTokens> {
  const cfg = getGitlabConfig();
  return tokenRequest(
    new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      grant_type: 'authorization_code',
      redirect_uri: cfg.redirectUri,
      code_verifier: codeVerifier(state),
    }),
    'auth',
  );
}

/**
 * Trade a refresh token for a fresh pair. GitLab **rotates**: this invalidates the
 * token pair passed in, so the caller must persist both new blobs before any other
 * request can use them (see token.ts, which does it under a row lock).
 */
export async function refreshTokens(refreshToken: string): Promise<GitlabTokens> {
  const cfg = getGitlabConfig();
  return tokenRequest(
    new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
      redirect_uri: cfg.redirectUri,
    }),
    'refresh',
  );
}

/** The authorizing user's identity, read once on connect for display. */
export async function fetchIdentity(accessToken: string): Promise<GitlabIdentity> {
  const res = await fetch(`${GITLAB_HOST}/api/v4/user`, {
    headers: { authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(GITLAB_TIMEOUT_MS),
  });
  if (!res.ok) throw new HttpError(502, 'GITLAB_AUTH_FAILED');
  const data = (await res.json()) as { id?: number; username?: string };
  return { id: String(data.id ?? ''), username: data.username ?? 'unknown' };
}
