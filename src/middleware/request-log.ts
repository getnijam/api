import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import { log } from '../lib/logger.js';
import type { AppEnv } from '../lib/types.js';

/**
 * Per-request logging. Binds a request id + child logger onto the context (`c.get('log')`)
 * so handlers can emit semantic events, and writes one structured `http.request` line per
 * request with method/path/status/duration and the authenticated identity (userId/orgId
 * only, no email or other PII). Runs for every API route.
 */
// Health/uptime probes hit constantly, bind a logger for the handler but don't emit a
// per-request line for them (they'd drown out everything useful).
const QUIET_PATHS = new Set(['/health']);

export const requestLog: MiddlewareHandler<AppEnv> = async (c, next) => {
  const requestId = c.req.header('x-request-id') ?? randomUUID();
  const reqLog = log.child({ requestId });
  c.set('requestId', requestId);
  c.set('log', reqLog);

  const start = performance.now();
  try {
    await next();
  } finally {
    // Guard (not `return`, that would swallow a thrown error before it reaches onError).
    if (!QUIET_PATHS.has(c.req.path)) {
      const durationMs = Math.round(performance.now() - start);
      // `user` is set by requireAuth on protected routes (undefined on public/ingest ones).
      const userId = c.get('user')?.id;
      const orgId = c.req.param('orgId');
      // Set only on an impersonation session: the internal user actually driving this
      // request. Emitting it on EVERY line (not just the two impersonation endpoints)
      // is what makes an impersonated session fully attributable in the log stream.
      const impersonatedBy = c.get('session')?.impersonatedBy;
      reqLog.info(
        {
          event: 'http.request',
          method: c.req.method,
          path: c.req.path,
          status: c.res.status,
          durationMs,
          ...(userId ? { userId } : {}),
          ...(orgId ? { orgId } : {}),
          ...(impersonatedBy ? { impersonatedBy } : {}),
        },
        `${c.req.method} ${c.req.path} → ${c.res.status} (${durationMs}ms)`,
      );
    }
  }
};
