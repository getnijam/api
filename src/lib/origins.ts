/**
 * Cross-origin policy for the API. The web app (WEB_URL) is always allowed; preview
 * deployments (e.g. Vercel PR previews) are allowed when PREVIEW_ORIGIN_REGEX is set
 * (a regex matched against the request Origin, e.g. `^https://.*\.vercel\.app$`).
 *
 * Centralized so CORS and the session-cookie SameSite decision agree on what counts
 * as a (cross-site) preview origin. Env is read lazily + memoized — never at import
 * time — matching the rest of the backend.
 */

function webOrigin(): string {
  return process.env.WEB_URL ?? 'http://localhost:5173';
}

let previewRegex: RegExp | null | undefined;
function getPreviewRegex(): RegExp | null {
  if (previewRegex === undefined) {
    const raw = process.env.PREVIEW_ORIGIN_REGEX;
    previewRegex = raw ? new RegExp(raw) : null;
  }
  return previewRegex;
}

/**
 * True when `origin` is a configured preview deployment. These are cross-site with
 * the API (different registrable domain), so their session cookie needs SameSite=None.
 */
export function isPreviewOrigin(origin: string): boolean {
  return getPreviewRegex()?.test(origin) ?? false;
}

/**
 * Resolve the CORS `Access-Control-Allow-Origin` value: echo the requesting origin
 * when it's allowed (credentialed requests can't use `*`), else null to deny.
 */
export function resolveCorsOrigin(origin: string): string | null {
  if (origin === webOrigin()) return origin;
  if (isPreviewOrigin(origin)) return origin;
  return null;
}
