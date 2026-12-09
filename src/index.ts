import './lib/load-env.js'; // must run before any module that reads process.env
import { OpenAPIHono } from '@hono/zod-openapi';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { cors } from 'hono/cors';
import { Scalar } from '@scalar/hono-api-reference';
import * as Sentry from '@sentry/node';
import { apiError, HttpError } from './lib/errors.js';
import { resolveCorsOrigin } from './lib/origins.js';
import { log } from './lib/logger.js';
import { requestLog } from './middleware/request-log.js';
import type { AppEnv } from './lib/types.js';
import {
  signupLimit,
  loginLimit,
  resendLimit,
  forgotPasswordLimit,
  slackTestLimit,
} from './middleware/rate-limit.js';
import { registerAuthRoutes } from './routes/auth/index.js';
import { registerOrgRoutes } from './routes/orgs/index.js';
import { registerProjectRoutes } from './routes/projects/index.js';
import { registerRunRoutes } from './routes/runs/index.js';
import { registerSecretKeyRoutes } from './routes/secret-keys/index.js';
import { registerInstanceRoutes } from './routes/instance/index.js';
import { registerIntegrationRoutes } from './routes/integrations/index.js';
import { registerStatusRoutes } from './routes/status/index.js';
import { registerInternalRoutes } from './routes/internal/index.js';
import { registerFeedbackRoutes } from './routes/feedback/index.js';
import { startStaleRunReaper } from './services/run-reaper.js';
import { startTokenSweeper } from './services/token-sweeper.js';
import { ConfigError } from './lib/env.js';
import { runMigrations, shouldMigrateOnBoot } from './db/migrate.js';
import { assertInstanceConfig, warnIfAutoJoinOrgMissing } from './services/instance.js';
import { ensureArtifactCors } from './services/storage.js';
import { APP_VERSION } from './lib/version.js';

// Configuration is read once, before anything listens. A bad value stops the boot with
// a message that names the variable (written straight to stderr, so it is not lost in a
// log transport that never gets to flush).
try {
  assertInstanceConfig();
} catch (err) {
  if (!(err instanceof ConfigError)) throw err;
  console.error(`[nijam] Invalid configuration: ${err.message}`);
  process.exit(1);
}

const app = new OpenAPIHono<AppEnv>({
  // Turn every zod validation failure into the standard error envelope.
  defaultHook: (result, c) => {
    if (!result.success) {
      const first = result.error.issues[0];
      return c.json(
        apiError('VALIDATION_FAILED', {
          field: first && first.path.length ? String(first.path[first.path.length - 1]) : undefined,
          details: result.error.issues,
        }),
        400,
      );
    }
  },
});

app.use(
  '*',
  cors({
    origin: resolveCorsOrigin,
    credentials: true,
  }),
);
// Structured per-request logging (replaces hono/logger) → stdout + Better Stack (OTLP).
app.use('*', requestLog);

// Rate limiters, applied before the route handlers they guard.
app.use('/v1/auth/signup', signupLimit);
app.use('/v1/auth/login', loginLimit);
app.use('/v1/auth/resend-verification', resendLimit);
app.use('/v1/auth/forgot-password', forgotPasswordLimit);
app.use('/v1/orgs/:orgId/integrations/slack/test', slackTestLimit);

app.get('/health', (c) => c.json({ status: 'ok' }));

// Deep service checks for the Better Stack status page (token-gated; see routes/status).
registerStatusRoutes(app);

registerAuthRoutes(app);
registerOrgRoutes(app);
registerProjectRoutes(app);
registerRunRoutes(app);
registerSecretKeyRoutes(app);
registerInstanceRoutes(app);
registerIntegrationRoutes(app);
registerInternalRoutes(app);
registerFeedbackRoutes(app);

// OpenAPI spec, drives the frontend Hey API codegen.
app.doc('/openapi.json', {
  openapi: '3.0.0',
  info: { title: 'Nijam API', version: APP_VERSION },
});

// Brand favicon for the docs page, served straight from ./public as a static file.
app.get('/favicon.svg', serveStatic({ root: './public' }));

// Interactive, browsable API docs at /docs.
app.get(
  '/docs',
  Scalar({ pageTitle: 'Nijam API', favicon: '/favicon.svg', url: '/openapi.json' }),
);

app.notFound((c) => c.json(apiError('NOT_FOUND'), 404));

app.onError((err, c) => {
  // Report only *unhandled* exceptions here. Expected `HttpError`s are by-design
  // (4xx) or wrap an underlying failure that's already captured at its source with
  // the real cause (e.g. the 5xx `ASSET_DELETE_FAILED`), so they aren't re-sent.
  if (!(err instanceof HttpError)) {
    Sentry.captureException(err, (scope) => {
      scope.setTransactionName(`${c.req.method} ${c.req.path}`);
      const user = c.get('user');
      if (user) scope.setUser({ id: user.id, email: user.email });
      return scope;
    });
    (c.get('log') ?? log).error(
      { event: 'http.error', method: c.req.method, path: c.req.path, err },
      'unhandled error',
    );
    return c.json(apiError('INTERNAL_ERROR'), 500);
  }
  return c.json(err.toEnvelope(), err.status);
});

// Bring the schema up to date before serving (production only, see db/migrate.ts).
if (shouldMigrateOnBoot()) await runMigrations();
await warnIfAutoJoinOrgMissing();

const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: app.fetch, port }, (info) => {
  log.info({ event: 'server.start', port: info.port }, `api listening on :${info.port}`);
});

// The Playwright trace viewer fetches trace bytes cross-origin, so the bucket has to
// allow it. Best-effort and additive: it needs bucket-admin rights the runtime
// credentials may not have, and it never removes a rule. Production only, so a local
// dev server never touches a shared bucket's policy.
if (process.env.NODE_ENV === 'production') {
  ensureArtifactCors().catch((err: unknown) => {
    log.warn(
      { event: 'storage.cors.skipped', err },
      'could not set the bucket CORS policy. Playwright traces open only once the bucket allows GET from https://trace.playwright.dev and the dashboard origin',
    );
  });
}

// Periodically mark abandoned runs (idle >1h) as 'canceled' so they don't sit on
// "Running" forever, e.g. a sharded run whose post-matrix completion step never ran.
startStaleRunReaper();

// Delete sessions and one-time tokens a week after they expire, so they do not pile up.
startTokenSweeper();

// Close the listening socket on shutdown so the port is released immediately -
// this lets `tsx watch` restart cleanly without EADDRINUSE, and lets the host
// drain connections on deploy.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}

export { app };
