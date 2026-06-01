import './lib/load-env.js'; // must run before any module that reads process.env
import { OpenAPIHono } from '@hono/zod-openapi';
import { serve } from '@hono/node-server';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';
import { apiReference } from '@scalar/hono-api-reference';
import { apiError, HttpError } from './lib/errors.js';
import type { AppEnv } from './lib/types.js';
import {
  signupLimit,
  loginLimit,
  resendLimit,
  forgotPasswordLimit,
} from './middleware/rate-limit.js';
import { registerAuthRoutes } from './routes/auth/index.js';
import { registerOrgRoutes } from './routes/orgs/index.js';
import { registerProjectRoutes } from './routes/projects/index.js';
import { registerRunRoutes } from './routes/runs/index.js';
import { registerSecretKeyRoutes } from './routes/secret-keys/index.js';
import { registerBillingRoutes } from './routes/billing/index.js';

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

app.use('*', logger());
app.use(
  '*',
  cors({
    origin: process.env.WEB_URL ?? 'http://localhost:5173',
    credentials: true,
  }),
);

// Rate limiters — applied before the route handlers they guard.
app.use('/v1/auth/signup', signupLimit);
app.use('/v1/auth/login', loginLimit);
app.use('/v1/auth/resend-verification', resendLimit);
app.use('/v1/auth/forgot-password', forgotPasswordLimit);

app.get('/health', (c) => c.json({ status: 'ok' }));

registerAuthRoutes(app);
registerOrgRoutes(app);
registerProjectRoutes(app);
registerRunRoutes(app);
registerSecretKeyRoutes(app);
registerBillingRoutes(app);

// OpenAPI spec — drives the frontend Hey API codegen.
app.doc('/openapi.json', {
  openapi: '3.0.0',
  info: { title: 'Nijam API', version: '0.1.0' },
});

// Interactive, browsable API docs at /docs.
app.get('/docs', apiReference({ pageTitle: 'Nijam API', spec: { url: '/openapi.json' } }));

app.notFound((c) => c.json(apiError('NOT_FOUND'), 404));

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json(err.toEnvelope(), err.status);
  }
  console.error('[nijam] unhandled error:', err);
  return c.json(apiError('INTERNAL_ERROR'), 500);
});

const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: app.fetch, port }, (info) => {
  console.log(`[nijam] api listening on http://localhost:${info.port}`);
});

// Close the listening socket on shutdown so the port is released immediately —
// this lets `tsx watch` restart cleanly without EADDRINUSE, and lets Fly.io
// drain connections on deploy.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => process.exit(0));
  });
}

export { app };
