import type { User, Session, SecretKey } from '../db/schema/index.js';
import type { AppLogger } from './logger.js';

/** Variables set on the Hono context by middleware. */
export type AppVariables = {
  user: User;
  session: Session;
  // Set by requireIngestKey on ingest routes (the authenticated CI credential).
  secretKey: SecretKey;
  // Set by the request-logging middleware (lib/logger + middleware/request-log).
  requestId: string;
  log: AppLogger;
};

export type AppEnv = { Variables: AppVariables };
