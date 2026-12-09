import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs } from '../db/schema/index.js';
import { assertEncryptionKey } from '../lib/crypto.js';
import { ConfigError } from '../lib/env.js';
import { instanceLimits } from '../lib/limits.js';
import { log } from '../lib/logger.js';
import { ssoConfig } from '../lib/sso.js';
import { mailerConfig } from './email.js';
import { storageConfig } from './storage.js';

/**
 * Read every piece of instance configuration once, before the server listens. A
 * malformed or partial setting throws `ConfigError` here, so it stops the boot with a
 * message that names the variable instead of surfacing later as odd behaviour (a typo
 * in a limit quietly meaning "unlimited", an upload failing on first use).
 */
export function assertInstanceConfig(): void {
  instanceLimits();
  storageConfig();
  mailerConfig();
  if (ssoConfig()) {
    // The single sign-on `state` is encrypted, so the flow cannot start without the key.
    try {
      assertEncryptionKey();
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ConfigError(
        `Single sign-on needs SECRET_ENCRYPTION_KEY, a 32-byte key in base64 (openssl rand -base64 32). ${detail}.`,
      );
    }
  }
}

/**
 * `SSO_AUTO_JOIN_ORG_ID` can only be checked against the database. A wrong or deleted
 * org must never take the instance down, so this logs and carries on: people still sign
 * in, they are just not added anywhere.
 */
export async function warnIfAutoJoinOrgMissing(): Promise<void> {
  const orgId = ssoConfig()?.autoJoinOrgId;
  if (!orgId) return;
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId), columns: { id: true } });
  if (org) return;
  log.error(
    { event: 'config.sso_auto_join_org_missing', orgId },
    'SSO_AUTO_JOIN_ORG_ID names an organization that does not exist. People can sign in but are not added to it. Copy the ID from Settings, General.',
  );
}
