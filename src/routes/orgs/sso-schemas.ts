import { z } from '@hono/zod-openapi';
import type { SsoSettings } from '../../services/sso-admin.js';

// SSO admin settings shapes. The client secret is WRITE-ONLY: never serialized back
// (mirrors the Slack bot token). `secretSet` tells the UI a secret exists. Email domains
// are managed separately (the shared Domains section), not on the connection.

export const SsoConnection = z
  .object({
    id: z.string().uuid(),
    provider: z.string(),
    issuerUrl: z.string(),
    clientId: z.string(),
    secretSet: z.boolean(),
    enforced: z.boolean(),
    status: z.enum(['active', 'disabled']),
  })
  .openapi('SsoConnection');

/** `connection: null` when SSO isn't configured for the org. */
export const SsoSettingsResponse = z
  .object({ connection: SsoConnection.nullable() })
  .openapi('SsoSettingsResponse');

export const UpsertSsoConnectionBody = z
  .object({
    provider: z.string().max(40).optional(),
    issuerUrl: z.string().url().max(500),
    clientId: z.string().min(1).max(500),
    /** Required on first create; omit to keep the existing secret on update. */
    clientSecret: z.string().min(1).max(2000).optional(),
    enforced: z.boolean().optional(),
    status: z.enum(['active', 'disabled']).optional(),
  })
  .openapi('UpsertSsoConnectionBody');

export function serializeSsoSettings(
  settings: SsoSettings | null,
): z.infer<typeof SsoSettingsResponse> {
  if (!settings) return { connection: null };
  const { connection } = settings;
  return {
    connection: {
      id: connection.id,
      provider: connection.provider,
      issuerUrl: connection.issuerUrl,
      clientId: connection.clientId,
      secretSet: connection.clientSecretEnc.length > 0,
      enforced: connection.enforced,
      status: connection.status,
    },
  };
}
