import { setCookie } from 'hono/cookie';
import type { Context } from 'hono';

export const SESSION_COOKIE = 'nijam_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_TTL_MS = SESSION_TTL_SECONDS * 1000;

/**
 * Set the session cookie.
 *
 * In production the web app and API are served from different domains (separate
 * Railway services), so the cookie must be `SameSite=None; Secure` to ride along
 * on cross-site credentialed requests. Locally everything is same-origin over
 * http://localhost, where `SameSite=Lax` works and `Secure` would drop the cookie.
 *
 * (If you later put both behind one parent domain — app.example.com + api.example.com
 * — you can switch the prod branch back to `Lax`, which is same-site there.)
 */
export function setSessionCookie(c: Context, rawToken: string): void {
  const isProd = process.env.NODE_ENV === 'production';
  setCookie(c, SESSION_COOKIE, rawToken, {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'None' : 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}
