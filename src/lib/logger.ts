import pino from 'pino';

// Structured application logging. The app ALWAYS writes to stdout; in production it
// *also* exports to Better Stack over OpenTelemetry (OTLP) when an OTLP logs endpoint is
// configured — otherwise it's a safe no-op exporter (mirrors instrument.ts: unset = inert).
//
// The OTLP exporter runs inside a Pino worker thread (pino-opentelemetry-transport), so it
// never touches the main process — no conflict with Sentry's in-process OpenTelemetry
// tracer. Endpoint + auth come from the standard OTel env vars:
//   OTEL_EXPORTER_OTLP_LOGS_ENDPOINT   e.g. https://<host>.betterstackdata.com/v1/logs
//   OTEL_EXPORTER_OTLP_LOGS_HEADERS    e.g. Authorization=Bearer <source-token>

const LEVEL = process.env.LOG_LEVEL ?? 'info';
const IS_PROD = process.env.NODE_ENV === 'production';
const OTLP_LOGS_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT ??
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT;

function buildTransport(): ReturnType<typeof pino.transport> | undefined {
  const targets: pino.TransportTargetOptions[] = [];

  // Production → ship structured logs to Better Stack via OTLP (worker thread).
  if (IS_PROD && OTLP_LOGS_ENDPOINT) {
    targets.push({
      target: 'pino-opentelemetry-transport',
      level: LEVEL,
      options: {
        resourceAttributes: {
          'service.name': 'nijam-api',
          'deployment.environment': process.env.NODE_ENV ?? 'production',
        },
        logRecordProcessorOptions: {
          recordProcessorType: 'batch',
          exporterOptions: { protocol: 'http/json' },
        },
      },
    });
  }

  // Local dev → human-readable console.
  if (!IS_PROD) {
    targets.push({
      target: 'pino-pretty',
      level: LEVEL,
      options: {
        colorize: true,
        translateTime: 'HH:MM:ss',
        ignore: 'pid,hostname,service,env',
      },
    });
  }

  return targets.length ? pino.transport({ targets }) : undefined;
}

function build(): pino.Logger {
  const base = {
    service: 'nijam-api',
    env: process.env.NODE_ENV ?? 'development',
  };
  const transport = buildTransport();
  // No transport (prod without OTLP configured) → plain JSON to stdout, still structured.
  return transport
    ? pino({ level: LEVEL, base }, transport)
    : pino({ level: LEVEL, base });
}

/** The root application logger. Prefer the per-request child via `c.get('log')` in handlers. */
export const log: pino.Logger = build();

/** A request- or context-scoped logger (a Pino child). */
export type AppLogger = pino.Logger;
