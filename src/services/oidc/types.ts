/** Bound on every outbound IdP call so a slow provider can't stall the request. */
export const OIDC_TIMEOUT_MS = 8000;

/** The subset of an OIDC discovery document we rely on. */
export interface OidcDiscovery {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  /** Advertised client-auth methods at the token endpoint — picks basic vs post. */
  tokenAuthMethods: string[];
}

/** Normalized identity read from the userinfo endpoint after the code exchange. */
export interface OidcIdentity {
  /** The IdP's stable subject id. */
  sub: string;
  /** Lowercased email (falls back to preferred_username/upn), or '' if none usable. */
  email: string;
  name: string | null;
}
