import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgSsoConnections } from '../db/schema/index.js';
import type { OrgSsoConnection } from '../db/schema/index.js';
import { encryptSecret } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { discover } from './oidc/discovery.js';

// Admin management of an org's SSO connection. Routes stay thin; the Pro gate and admin
// authz live in the route handlers (assertOrgAdmin + assertOrgPro). Email domains are no
// longer owned here, they live in the shared org_domains table (services/org-domains.ts)
// and SSO reads the org's verified domains via sso-config.

export interface SsoSettings {
  connection: OrgSsoConnection;
}

export interface UpsertConnectionInput {
  provider?: string;
  issuerUrl: string;
  clientId: string;
  /** Required on first create; omitted on update keeps the stored secret. */
  clientSecret?: string;
  jitProvisioning?: boolean;
  enforced?: boolean;
  defaultRole?: 'admin' | 'member';
  status?: 'active' | 'disabled';
}

/** The org's connection, or null if SSO isn't configured. */
export async function getSsoSettings(orgId: string): Promise<SsoSettings | null> {
  const connection = await db.query.orgSsoConnections.findFirst({
    where: eq(orgSsoConnections.orgId, orgId),
  });
  return connection ? { connection } : null;
}

/**
 * Create or update the org's single SSO connection. Validates the issuer is a reachable
 * OIDC provider (discovery) before saving, encrypts the client secret at rest, and
 * requires a secret on first create.
 */
export async function upsertConnection(
  orgId: string,
  userId: string,
  input: UpsertConnectionInput,
): Promise<SsoSettings> {
  const issuerUrl = input.issuerUrl.trim().replace(/\/+$/, '');
  await discover(issuerUrl); // throws 503 SSO_DISCOVERY_FAILED if not a valid OIDC issuer

  const existing = await db.query.orgSsoConnections.findFirst({
    where: eq(orgSsoConnections.orgId, orgId),
  });

  if (!existing && !input.clientSecret) {
    throw new HttpError(400, 'VALIDATION_FAILED', {
      message: 'A client secret is required.',
      field: 'clientSecret',
    });
  }

  const secretEnc = input.clientSecret ? encryptSecret(input.clientSecret) : undefined;

  if (existing) {
    await db
      .update(orgSsoConnections)
      .set({
        provider: input.provider ?? existing.provider,
        issuerUrl,
        clientId: input.clientId.trim(),
        ...(secretEnc ? { clientSecretEnc: secretEnc } : {}),
        jitProvisioning: input.jitProvisioning ?? existing.jitProvisioning,
        enforced: input.enforced ?? existing.enforced,
        defaultRole: input.defaultRole ?? existing.defaultRole,
        status: input.status ?? existing.status,
        updatedAt: new Date(),
      })
      .where(eq(orgSsoConnections.id, existing.id));
  } else {
    await db.insert(orgSsoConnections).values({
      orgId,
      provider: input.provider ?? 'oidc',
      issuerUrl,
      clientId: input.clientId.trim(),
      clientSecretEnc: secretEnc!,
      jitProvisioning: input.jitProvisioning ?? true,
      enforced: input.enforced ?? false,
      defaultRole: input.defaultRole ?? 'member',
      status: input.status ?? 'active',
      createdByUserId: userId,
    });
  }

  return (await getSsoSettings(orgId))!;
}

/** Delete the org's connection (cascades identity links; users + verified domains persist). */
export async function deleteConnection(orgId: string): Promise<void> {
  await db.delete(orgSsoConnections).where(eq(orgSsoConnections.orgId, orgId));
}
