import type { Context } from 'hono';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import {
  authCheck,
  ingestCheck,
  mcpCheck,
  userManagementCheck,
  tokensMatch,
  type ServiceCheckResult,
} from './checks.js';

// Service-check endpoints for the Better Stack status page. These are operational
// probes, NOT part of the public API contract — so, like `/health`, they're plain
// Hono routes deliberately kept OUT of the OpenAPI spec and the generated frontend
// client. Each probe runs a synthetic end-to-end exercise of a subsystem inside a
// transaction that is always rolled back (see checks.ts): real code paths, zero
// persisted data, no emails sent.
//
// Gated behind STATUS_CHECK_TOKEN (the checks run somewhat-expensive work — argon2
// hashing, DB transactions — so they must not be open to abuse). Unset = the
// endpoints are inert (503), matching the repo's lazy-config pattern. Point the
// Better Stack monitor at each URL with an `Authorization: Bearer <token>` header.

const CHECKS = {
  auth: authCheck,
  ingest: ingestCheck,
  mcp: mcpCheck,
  'user-management': userManagementCheck,
} as const;

type ServiceName = keyof typeof CHECKS;

export function registerStatusRoutes(app: OpenAPIHono<AppEnv>): void {
  // Aggregate: runs every check (handy for a single overall status monitor).
  app.get('/v1/status', (c) => handleStatus(c, Object.keys(CHECKS) as ServiceName[]));
  // Per-service probes.
  for (const name of Object.keys(CHECKS) as ServiceName[]) {
    app.get(`/v1/status/${name}`, (c) => handleStatus(c, [name]));
  }
}

async function handleStatus(c: Context<AppEnv>, services: ServiceName[]) {
  // A health probe must never be cached by a proxy/CDN — every poll is a fresh check.
  c.header('Cache-Control', 'no-store');

  const expected = configuredToken();
  if (!expected) {
    return c.json({ status: 'disabled', error: 'STATUS_CHECK_TOKEN is not configured' }, 503);
  }
  if (!authorized(c, expected)) {
    return c.json({ status: 'unauthorized' }, 401);
  }

  const results = await Promise.all(services.map((name) => CHECKS[name]()));
  const ok = results.every((r) => r.ok);
  const status = ok ? 200 : 503;

  // A single-service probe returns that service's result directly; the aggregate
  // wraps them. Better Stack treats the 2xx/5xx as up/down and can also keyword
  // match `"ok":true`.
  if (services.length === 1) {
    return c.json(results[0] as ServiceCheckResult, status);
  }
  const durationMs = Math.max(0, ...results.map((r) => r.durationMs));
  return c.json({ service: 'all', ok, durationMs, services: results }, status);
}

/** The configured status-check token, or null when the feature is disabled. */
function configuredToken(): string | null {
  const token = process.env.STATUS_CHECK_TOKEN;
  return token && token.length > 0 ? token : null;
}

/** Accept the token via `Authorization: Bearer`, `X-Status-Token`, or `?token=`. */
function authorized(c: Context<AppEnv>, expected: string): boolean {
  const authHeader = c.req.header('authorization') ?? '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : '';
  const provided = bearer || c.req.header('x-status-token') || c.req.query('token') || '';
  return provided.length > 0 && tokensMatch(provided, expected);
}
