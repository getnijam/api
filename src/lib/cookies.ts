import { setCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { isPreviewOrigin } from './origins.js';

export const SESSION_COOKIE = 'nijam_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

// Impersonation sessions are short-lived on purpose: a forgotten "signed in as a
// customer" cookie should expire on its own, well before a normal session would.
// Long enough to reproduce a bug, short enough that it is never left lying around.
export const IMPERSONATION_TTL_SECONDS = 15 * 60; // 15 minutes

/**
 * Set the session cookie.
 *
 * The web app (www.nijam.dev) and API (api.nijam.dev) share the registrable
 * domain nijam.dev, so they're **same-site**: a `SameSite=Lax` cookie still rides
 * along on the cross-origin-but-same-site API calls, while keeping the stricter
 * CSRF posture. A self-hosted instance needs the same: the dashboard and the API on
 * one registrable domain (or both on localhost).
 *
 * `Secure` in production, see {@link secureCookies}.
 *
 * Preview deployments (e.g. Vercel PR previews, matched by PREVIEW_ORIGIN_REGEX)
 * live on a *different* registrable domain, so they're cross-site: their cookie
 * must be `SameSite=None` (+ Secure) or the browser won't send it back on API
 * calls. This downgrade is scoped to preview origins only, prod stays `Lax`.
 *
 * `ttlSeconds` defaults to the normal 30 days; impersonation passes the shorter
 * IMPERSONATION_TTL_SECONDS so the cookie dies with the session row.
 */
/**
 * Whether cookies carry `Secure`. Always in production, with one exception: an instance
 * whose operator explicitly set `API_PUBLIC_URL` to a plain `http://` address (a first
 * local run of the Docker setup, or an internal network without TLS). A browser drops
 * a `Secure` cookie arriving over http, so sign-in would silently never stick. An unset
 * `API_PUBLIC_URL` never weakens the cookie.
 */
export function secureCookies(): boolean {
  if (process.env.NODE_ENV !== 'production') return false;
  return !(process.env.API_PUBLIC_URL ?? '').trim().toLowerCase().startsWith('http://');
}

export function setSessionCookie(
  c: Context,
  rawToken: string,
  ttlSeconds: number = SESSION_TTL_SECONDS,
): void {
  const crossSitePreview = isPreviewOrigin(c.req.header('origin') ?? '');
  setCookie(c, SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure: secureCookies() || crossSitePreview,
    sameSite: crossSitePreview ? 'None' : 'Lax',
    path: '/',
    maxAge: ttlSeconds,
  });
}
