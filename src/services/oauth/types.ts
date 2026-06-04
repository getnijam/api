import type { OAuthProvider } from '../oauth-config.js';

/** Normalized identity returned by a provider client after the code exchange. */
export interface OAuthIdentity {
  provider: OAuthProvider;
  /** The provider's stable user id (Google `sub`, GitHub numeric id as text). */
  providerUserId: string;
  /** Lowercased email, or '' when the provider exposed no usable email. */
  email: string;
  /** Whether the provider has verified that email (gates linking/creating accounts). */
  emailVerified: boolean;
  name: string | null;
}

/** Bound on every outbound provider call so a slow provider can't stall the request. */
export const OAUTH_TIMEOUT_MS = 8000;
