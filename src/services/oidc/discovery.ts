import { HttpError } from '../../lib/errors.js';
import { OIDC_TIMEOUT_MS, type OidcDiscovery } from './types.js';

// Generic OIDC discovery: every provider (Okta, Azure AD, Auth0, Google Workspace,
// Ping, OneLogin…) advertises its endpoints at `${issuer}/.well-known/openid-configuration`.
// We read them at runtime, so there are no provider-specific endpoints baked into the
// code — a new IdP is just a different issuer URL. Results are memoized in-process
// (endpoints are effectively static), mirroring the lazy-singleton style of getR2().

const cache = new Map<string, OidcDiscovery>();

interface RawDiscovery {
  issuer?: string;
  authorization_endpoint?: string;
  token_endpoint?: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

/** Normalize the issuer to its discovery document URL (issuer may end with `/`). */
function wellKnownUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
}

/**
 * Fetch + cache the discovery document for an issuer. Throws 503 SSO_DISCOVERY_FAILED
 * if the issuer is unreachable or the document is missing the endpoints we need (so an
 * admin typo or a non-OIDC URL surfaces as a clear, user-facing error).
 */
export async function discover(issuer: string): Promise<OidcDiscovery> {
  const cached = cache.get(issuer);
  if (cached) return cached;

  let raw: RawDiscovery;
  try {
    const res = await fetch(wellKnownUrl(issuer), {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(OIDC_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`discovery returned ${res.status}`);
    raw = (await res.json()) as RawDiscovery;
  } catch {
    throw new HttpError(503, 'SSO_DISCOVERY_FAILED');
  }

  if (
    !raw.authorization_endpoint ||
    !raw.token_endpoint ||
    !raw.userinfo_endpoint
  ) {
    throw new HttpError(503, 'SSO_DISCOVERY_FAILED');
  }

  const discovery: OidcDiscovery = {
    issuer: raw.issuer ?? issuer,
    authorizationEndpoint: raw.authorization_endpoint,
    tokenEndpoint: raw.token_endpoint,
    userinfoEndpoint: raw.userinfo_endpoint,
    // Default to client_secret_basic per the OIDC spec when the provider doesn't say.
    tokenAuthMethods: raw.token_endpoint_auth_methods_supported ?? ['client_secret_basic'],
  };
  cache.set(issuer, discovery);
  return discovery;
}
