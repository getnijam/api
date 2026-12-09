import { HttpError } from '../lib/errors.js';

// Social-login (Google / GitHub) OAuth config, resolved lazily so importing this
// module has no env side effects and the server boots without OAuth set up.
// Mirrors getSlackConfig(): unset → 503, feature inert.

export type OAuthProvider = 'google' | 'github';

export interface OAuthProviderConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

function apiBase(): string {
  return (process.env.API_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
}

function redirectUri(provider: OAuthProvider): string {
  return `${apiBase()}/v1/auth/oauth/${provider}/callback`;
}

export function getGoogleOAuthConfig(): OAuthProviderConfig {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new HttpError(503, 'OAUTH_NOT_CONFIGURED');
  return { clientId, clientSecret, redirectUri: redirectUri('google') };
}

export function getGitHubOAuthConfig(): OAuthProviderConfig {
  const clientId = process.env.GITHUB_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GITHUB_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new HttpError(503, 'OAUTH_NOT_CONFIGURED');
  return { clientId, clientSecret, redirectUri: redirectUri('github') };
}

/**
 * Whether sign-in with `provider` can work on this instance (cheap, no throw): its
 * client id and secret plus the shared state secret. Lets the sign-in page show only
 * the buttons that do something.
 */
export function oauthProviderConfigured(provider: OAuthProvider): boolean {
  const prefix = provider === 'google' ? 'GOOGLE_OAUTH' : 'GITHUB_OAUTH';
  return Boolean(
    process.env[`${prefix}_CLIENT_ID`] &&
      process.env[`${prefix}_CLIENT_SECRET`] &&
      process.env.OAUTH_STATE_SECRET,
  );
}

export function getOAuthConfig(provider: OAuthProvider): OAuthProviderConfig {
  return provider === 'google' ? getGoogleOAuthConfig() : getGitHubOAuthConfig();
}
