import { getGitHubOAuthConfig } from '../oauth-config.js';
import { OAUTH_TIMEOUT_MS, type OAuthIdentity } from './types.js';

// GitHub OAuth on global `fetch` — no SDK. GitHub isn't OIDC, so after the token
// exchange we read the profile from /user and the email from /user/emails, picking
// the primary *verified* address (the `user:email` scope is required for the latter).

/** The GitHub consent URL to redirect the user to. */
export function githubAuthorizeUrl(state: string): string {
  const cfg = getGitHubOAuthConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    scope: 'read:user user:email',
    state,
    allow_signup: 'true',
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
}
interface GitHubUser {
  id?: number;
  name?: string | null;
  login?: string;
}
interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
}

/** Exchange the `code` for the user's GitHub identity (primary verified email). */
export async function githubIdentity(code: string): Promise<OAuthIdentity> {
  const cfg = getGitHubOAuthConfig();

  const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: cfg.redirectUri,
    }),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  const token = (await tokenRes.json()) as TokenResponse;
  if (!token.access_token) throw new Error('github: token exchange failed');

  const headers = {
    Authorization: `Bearer ${token.access_token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nijam-api',
  };
  const [userRes, emailRes] = await Promise.all([
    fetch('https://api.github.com/user', { headers, signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS) }),
    fetch('https://api.github.com/user/emails', { headers, signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS) }),
  ]);
  const user = (await userRes.json()) as GitHubUser;
  const emails = (await emailRes.json()) as GitHubEmail[];
  if (!user.id) throw new Error('github: profile fetch failed');

  // Prefer the primary verified email, else any verified email. A user whose email
  // isn't verified yields emailVerified:false → the merge logic refuses to link/create.
  const verified = Array.isArray(emails)
    ? (emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified))
    : undefined;

  return {
    provider: 'github',
    providerUserId: String(user.id),
    email: verified ? verified.email.toLowerCase() : '',
    emailVerified: Boolean(verified),
    name: user.name ?? user.login ?? null,
  };
}
