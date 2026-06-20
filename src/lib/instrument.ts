// Error-monitoring init — loaded FIRST (before any instrumented module) via the
// `node --import ./dist/lib/instrument.js` start flag, so HTTP/DB auto-instrumentation
// hooks. Events go to **Better Stack**, which ingests via the Sentry SDK. The DSN comes
// from SENTRY_DSN (the API's own Better Stack source — set it on Railway for prod; in
// `.env` for local). Unset → no init, no events. `dev` (`tsx watch`) never loads this
// file (no `--import`), so local development is always a true no-op regardless.
import './load-env.js';
import * as Sentry from '@sentry/node';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV ?? 'development',
    release: process.env.SENTRY_RELEASE,
    tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0.1),
    // Never let Sentry attach IPs/cookies/headers by default.
    sendDefaultPii: false,
    // Backstop scrub: drop anything sensitive that an integration might attach.
    beforeSend(event) {
      scrubRequest(event);
      return event;
    },
    beforeSendTransaction(event) {
      scrubRequest(event);
      return event;
    },
  });
}

/** Strip cookies, auth headers, and request bodies from an event before it leaves the box. */
function scrubRequest(event: Sentry.Event): void {
  const req = event.request;
  if (!req) return;
  delete req.cookies;
  delete req.data; // request body
  if (req.headers) {
    for (const h of ['cookie', 'Cookie', 'authorization', 'Authorization']) {
      delete req.headers[h];
    }
  }
}
