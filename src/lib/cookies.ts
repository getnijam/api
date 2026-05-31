import { setCookie } from 'hono/cookie';
import type { Context } from 'hono';

export const SESSION_COOKIE = 'nijam_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

/**
 * Set the session cookie.
 *
 * The web app (www.nijam.dev) and API (api.nijam.dev) share the registrable
 * domain nijam.dev, so they're **same-site**: a `SameSite=Lax` cookie still rides
 * along on the cross-origin-but-same-site API calls, while keeping the stricter
 * CSRF posture. `Secure` only in production (localhost is plain http).
 *
 * If the API ever moves to a different registrable domain (e.g. *.railway.app),
 * switch the prod branch to `SameSite=None` (which additionally requires Secure).
 */
export function setSessionCookie(c: Context, rawToken: string): void {
  setCookie(c, SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}
