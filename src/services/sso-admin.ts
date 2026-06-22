import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgSsoConnections, orgSsoDomains } from '../db/schema/index.js';
import type { OrgSsoConnection, OrgSsoDomain } from '../db/schema/index.js';
import { encryptSecret, generateToken } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { discover } from './oidc/discovery.js';
import { checkDomainTxt, isPublicEmailDomain, normalizeDomain } from './sso-config.js';

// Admin management of an org's SSO connection + domains. Routes stay thin; the Pro gate
// and admin authz live in the route handlers (assertOrgAdmin + assertOrgPro).

export interface SsoSettings {
  connection: OrgSsoConnection;
  domains: OrgSsoDomain[];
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

/** The org's connection + its domains, or null if SSO isn't configured. */
export async function getSsoSettings(orgId: string): Promise<SsoSettings | null> {
  const connection = await db.query.orgSsoConnections.findFirst({
    where: eq(orgSsoConnections.orgId, orgId),
  });
  if (!connection) return null;
  const domains = await db
    .select()
    .from(orgSsoDomains)
    .where(eq(orgSsoDomains.connectionId, connection.id));
  return { connection, domains };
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

/** Delete the org's connection (cascades its domains + identity links; users persist). */
export async function deleteConnection(orgId: string): Promise<void> {
  await db.delete(orgSsoConnections).where(eq(orgSsoConnections.orgId, orgId));
}

/** Add a (company, non-public) email domain to the connection — unverified until DNS check. */
export async function addDomain(orgId: string, rawDomain: string): Promise<SsoSettings> {
  const settings = await getSsoSettings(orgId);
  if (!settings) throw new HttpError(404, 'SSO_NOT_CONFIGURED');

  const domain = normalizeDomain(rawDomain);
  if (!domain || !domain.includes('.')) {
    throw new HttpError(400, 'VALIDATION_FAILED', { message: 'Enter a valid domain.', field: 'domain' });
  }
  if (isPublicEmailDomain(domain)) throw new HttpError(400, 'SSO_DOMAIN_PUBLIC');

  // Globally unique: another org may already hold this domain (or this org has it).
  const taken = await db.query.orgSsoDomains.findFirst({
    where: eq(orgSsoDomains.domain, domain),
  });
  if (taken) throw new HttpError(409, 'SSO_DOMAIN_IN_USE');

  await db.insert(orgSsoDomains).values({
    connectionId: settings.connection.id,
    orgId,
    domain,
    verificationToken: generateToken(16),
  });
  return (await getSsoSettings(orgId))!;
}

/** Run the DNS TXT check for a domain; mark verified on success. */
export async function verifyDomain(orgId: string, domainId: string): Promise<SsoSettings> {
  const row = await db.query.orgSsoDomains.findFirst({
    where: and(eq(orgSsoDomains.id, domainId), eq(orgSsoDomains.orgId, orgId)),
  });
  if (!row) throw new HttpError(404, 'SSO_DOMAIN_NOT_FOUND');

  if (!row.verifiedAt) {
    const ok = await checkDomainTxt(row.domain, row.verificationToken);
    if (!ok) throw new HttpError(400, 'SSO_DOMAIN_VERIFICATION_FAILED');
    await db
      .update(orgSsoDomains)
      .set({ verifiedAt: new Date() })
      .where(eq(orgSsoDomains.id, domainId));
  }
  return (await getSsoSettings(orgId))!;
}

/** Remove a domain from the connection. */
export async function removeDomain(orgId: string, domainId: string): Promise<SsoSettings> {
  const row = await db.query.orgSsoDomains.findFirst({
    where: and(eq(orgSsoDomains.id, domainId), eq(orgSsoDomains.orgId, orgId)),
  });
  if (!row) throw new HttpError(404, 'SSO_DOMAIN_NOT_FOUND');
  await db.delete(orgSsoDomains).where(eq(orgSsoDomains.id, domainId));
  return (await getSsoSettings(orgId))!;
}
