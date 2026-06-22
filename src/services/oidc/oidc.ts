import { OIDC_TIMEOUT_MS, type OidcDiscovery, type OidcIdentity } from './types.js';

// Generic OIDC Authorization-Code client (with PKCE) on global `fetch` — no SDK,
// no provider branches. We exchange the code for an access token, then read the
// profile from the userinfo endpoint (so we never parse/verify a JWT id_token
// ourselves — matching the existing Google social-login flow). Trust is established
// by the direct server-to-server TLS to the issuer's own endpoints.

export interface OidcClientConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

/** The consent URL to redirect the user to. `codeChallenge` is the S256 PKCE challenge. */
export function buildAuthorizeUrl(
  discovery: OidcDiscovery,
  cfg: Pick<OidcClientConfig, 'clientId' | 'redirectUri'>,
  state: string,
  codeChallenge: string,
): string {
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });
  return `${discovery.authorizationEndpoint}?${params.toString()}`;
}

interface TokenResponse {
  access_token?: string;
}

/** Userinfo claims vary by provider — read defensively with fallbacks (see below). */
interface UserInfo {
  sub?: string;
  email?: string;
  preferred_username?: string;
  upn?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
}

/** Pick an email-shaped claim: Azure AD often omits `email`, exposing it as upn/preferred_username. */
function resolveEmail(info: UserInfo): string {
  const candidate = info.email ?? info.upn ?? info.preferred_username ?? '';
  return candidate.includes('@') ? candidate.toLowerCase() : '';
}

/** `name`, else assemble from given/family, else null. */
function resolveName(info: UserInfo): string | null {
  if (info.name) return info.name;
  const parts = [info.given_name, info.family_name].filter(Boolean);
  return parts.length ? parts.join(' ') : null;
}

/** Send client credentials the way the token endpoint advertises (basic vs post). */
function tokenAuth(
  discovery: OidcDiscovery,
  cfg: OidcClientConfig,
  body: URLSearchParams,
): { headers: Record<string, string>; body: URLSearchParams } {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  if (discovery.tokenAuthMethods.includes('client_secret_post')) {
    body.set('client_id', cfg.clientId);
    body.set('client_secret', cfg.clientSecret);
  } else {
    const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64');
    headers.Authorization = `Basic ${basic}`;
  }
  return { headers, body };
}

/** Exchange the `code` (with the PKCE verifier) for the user's OIDC identity. */
export async function exchangeAndFetchIdentity(
  discovery: OidcDiscovery,
  cfg: OidcClientConfig,
  code: string,
  codeVerifier: string,
): Promise<OidcIdentity> {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: cfg.redirectUri,
    code_verifier: codeVerifier,
  });
  const { headers, body } = tokenAuth(discovery, cfg, params);

  const tokenRes = await fetch(discovery.tokenEndpoint, {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(OIDC_TIMEOUT_MS),
  });
  const token = (await tokenRes.json()) as TokenResponse;
  if (!token.access_token) throw new Error('oidc: token exchange failed');

  const infoRes = await fetch(discovery.userinfoEndpoint, {
    headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(OIDC_TIMEOUT_MS),
  });
  const info = (await infoRes.json()) as UserInfo;
  if (!info.sub) throw new Error('oidc: userinfo missing sub');

  return {
    sub: info.sub,
    email: resolveEmail(info),
    name: resolveName(info),
  };
}
