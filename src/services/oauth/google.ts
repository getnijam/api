import { getGoogleOAuthConfig } from '../oauth-config.js';
import { OAUTH_TIMEOUT_MS, type OAuthIdentity } from './types.js';

// Google OAuth (OIDC) on global `fetch` — no SDK. We exchange the code for an
// access token, then read the verified profile from the OIDC userinfo endpoint
// (so we never have to parse/verify a JWT id_token ourselves).

/** The Google consent URL to redirect the user to. */
export function googleAuthorizeUrl(state: string): string {
  const cfg = getGoogleOAuthConfig();
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'online',
    prompt: 'select_account',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
}
interface UserInfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

/** Exchange the `code` for the user's verified Google identity. */
export async function googleIdentity(code: string): Promise<OAuthIdentity> {
  const cfg = getGoogleOAuthConfig();

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      code,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  const token = (await tokenRes.json()) as TokenResponse;
  if (!token.access_token) throw new Error('google: token exchange failed');

  const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { Authorization: `Bearer ${token.access_token}` },
    signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
  });
  const info = (await infoRes.json()) as UserInfo;
  if (!info.sub || !info.email) throw new Error('google: userinfo missing sub/email');

  return {
    provider: 'google',
    providerUserId: info.sub,
    email: info.email.toLowerCase(),
    emailVerified: info.email_verified === true,
    name: info.name ?? null,
  };
}
