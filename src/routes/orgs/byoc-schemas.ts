import { z } from '@hono/zod-openapi';
import type { OrgByocConfig } from '../../db/schema/index.js';

const StorageProvider = z.enum(['s3', 'gcs', 'azure']);
const ByocStatus = z.enum(['pending', 'active', 'error']);

// Provider-specific credentials. All optional at the schema level; the service enforces
// the required set per provider (s3: accessKeyId/secretAccessKey, gcs: clientEmail/
// privateKey, azure: accountName/accountKey). Never echoed back in a response.
export const StorageCredentials = z
  .object({
    accessKeyId: z.string().optional(),
    secretAccessKey: z.string().optional(),
    clientEmail: z.string().optional(),
    privateKey: z.string().optional(),
    projectId: z.string().optional(),
    accountName: z.string().optional(),
    accountKey: z.string().optional(),
  })
  .openapi('ByocStorageCredentials');

export const ByocStorageInput = z
  .object({
    provider: StorageProvider.optional(),
    bucket: z.string().min(1).optional(), // bucket (s3/gcs) or container (azure)
    region: z.string().optional(),
    endpoint: z.string().optional(),
    prefix: z.string().optional(),
    credentials: StorageCredentials.optional(),
  })
  .openapi('ByocStorageInput');

// BYOC is an all-or-nothing bundle. `enabled: true` requires BOTH `dsn` and `storage`;
// `enabled: false` reverts everything to managed. The PUT body and the connection-test body
// share this shape (test just probes whatever is provided).
export const ByocUpdateBody = z
  .object({
    enabled: z.boolean(),
    // Required when enabling; a Postgres connection string with create-table privileges.
    dsn: z.string().min(1).optional(),
    storage: ByocStorageInput.optional(),
  })
  .openapi('ByocUpdateBody');

const SubsystemResult = z.object({ ok: z.boolean(), error: z.string().optional() });
export const ByocTestResponse = z
  .object({ db: SubsystemResult.optional(), storage: SubsystemResult.optional() })
  .openapi('ByocTestResponse');

// Response NEVER includes the DSN or credentials, only booleans indicating a secret is set.
export const ByocConfigResponse = z
  .object({
    db: z.object({
      enabled: z.boolean(),
      status: ByocStatus.nullable(),
      schemaVersion: z.string().nullable(),
      lastCheckedAt: z.string().nullable(),
      lastError: z.string().nullable(),
      dsnSet: z.boolean(),
      // Redacted DSN (password stripped) for the connected-state UI; null when not set.
      dsnSummary: z.string().nullable(),
    }),
    storage: z.object({
      enabled: z.boolean(),
      status: ByocStatus.nullable(),
      provider: StorageProvider.nullable(),
      bucket: z.string().nullable(),
      region: z.string().nullable(),
      endpoint: z.string().nullable(),
      prefix: z.string().nullable(),
      lastError: z.string().nullable(),
      credentialsSet: z.boolean(),
    }),
    // Whether the org may enable BYOC: true if it has no projects yet (BYOC is set up on a
    // fresh org) or is already on BYOC. False = it has data; the UI shows "create a new org".
    eligible: z.boolean(),
  })
  .openapi('ByocConfigResponse');

/** Serialize a config row (or its absence) to the response, omitting every secret. */
export function serializeByoc(
  config: OrgByocConfig | null,
  eligible: boolean,
): z.infer<typeof ByocConfigResponse> {
  return {
    eligible,
    db: {
      enabled: config?.dbEnabled ?? false,
      status: config?.dbStatus ?? null,
      schemaVersion: config?.dbSchemaVersion ?? null,
      lastCheckedAt: config?.dbLastCheckedAt?.toISOString() ?? null,
      lastError: config?.dbLastError ?? null,
      dsnSet: Boolean(config?.dbDsnEncrypted),
      dsnSummary: config?.dbDsnSummary ?? null,
    },
    storage: {
      enabled: config?.storageEnabled ?? false,
      status: config?.storageStatus ?? null,
      provider: config?.storageProvider ?? null,
      bucket: config?.storageBucket ?? null,
      region: config?.storageRegion ?? null,
      endpoint: config?.storageEndpoint ?? null,
      prefix: config?.storagePrefix ?? null,
      lastError: config?.storageLastError ?? null,
      credentialsSet: Boolean(config?.storageCredentialsEncrypted),
    },
  };
}
