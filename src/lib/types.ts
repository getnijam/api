import type { User, Session, SecretKey } from '../db/schema/index.js';

/** Variables set on the Hono context by middleware. */
export type AppVariables = {
  user: User;
  session: Session;
  // Set by requireIngestKey on ingest routes (the authenticated CI credential).
  secretKey: SecretKey;
};

export type AppEnv = { Variables: AppVariables };
