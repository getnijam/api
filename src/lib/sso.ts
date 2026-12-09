import { ConfigError, envBoolean, envString } from './env.js';

/**
 * Instance-wide single sign-on (OIDC), configured only through env. There is no
 * settings page and no per-organization connection: the operator chooses one provider
 * for everyone. Unset means off, which is how the hosted sandbox runs.
 */
export interface SsoConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  /** Password and Google/GitHub sign-in are turned off. */
  enforced: boolean;
  /** The one organization people signing in are added to, as members, once. */
  autoJoinOrgId: string | null;
  /** Button label ("Continue with Okta"). Null falls back to "Continue with SSO". */
  providerName: string | null;
}

/** An issuer without trailing slashes, so the env value and stored identities compare equal. */
export function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/+$/, '');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readSsoConfig(): SsoConfig | null {
  const issuerUrl = envString('SSO_ISSUER_URL');
  const clientId = envString('SSO_CLIENT_ID');
  const clientSecret = envString('SSO_CLIENT_SECRET');
  const enforced = envBoolean('SSO_ENFORCED');
  const autoJoinOrgId = envString('SSO_AUTO_JOIN_ORG_ID');
  const providerName = envString('SSO_PROVIDER_NAME');

  const set = [issuerUrl, clientId, clientSecret].filter((v) => v !== null).length;
  if (set === 0) {
    if (enforced) {
      throw new ConfigError(
        'SSO_ENFORCED is true but single sign-on is not configured. Set SSO_ISSUER_URL, SSO_CLIENT_ID and SSO_CLIENT_SECRET, or unset SSO_ENFORCED.',
      );
    }
    if (autoJoinOrgId) {
      throw new ConfigError(
        'SSO_AUTO_JOIN_ORG_ID is set but single sign-on is not configured. Set SSO_ISSUER_URL, SSO_CLIENT_ID and SSO_CLIENT_SECRET, or unset it.',
      );
    }
    return null;
  }
  if (!issuerUrl || !clientId || !clientSecret) {
    throw new ConfigError(
      'Single sign-on needs SSO_ISSUER_URL, SSO_CLIENT_ID and SSO_CLIENT_SECRET together. Set all three, or none.',
    );
  }
  if (autoJoinOrgId && !UUID.test(autoJoinOrgId)) {
    throw new ConfigError(
      `SSO_AUTO_JOIN_ORG_ID must be an organization ID (a UUID), got "${autoJoinOrgId}". Copy it from Settings, General.`,
    );
  }
  return {
    issuerUrl: normalizeIssuer(issuerUrl),
    clientId,
    clientSecret,
    enforced,
    autoJoinOrgId: autoJoinOrgId ? autoJoinOrgId.toLowerCase() : null,
    providerName,
  };
}

let cached: { value: SsoConfig | null } | undefined;

/** The provider from env, or null when single sign-on is off. Throws `ConfigError` on a partial setup. */
export function ssoConfig(): SsoConfig | null {
  cached ??= { value: readSsoConfig() };
  return cached.value;
}

/** The redirect URI operators register at their provider. */
export function ssoRedirectUri(): string {
  const base = (process.env.API_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
  return `${base}/v1/auth/sso/callback`;
}

/** Whether password and social sign-in are turned off for the whole instance. */
export function isSsoEnforced(): boolean {
  return ssoConfig()?.enforced ?? false;
}

/** Whether `orgId` is the organization `SSO_AUTO_JOIN_ORG_ID` names. */
export function isSsoAutoJoinOrg(orgId: string): boolean {
  return ssoConfig()?.autoJoinOrgId === orgId.toLowerCase();
}
