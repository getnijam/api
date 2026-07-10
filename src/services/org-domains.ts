import { promises as dns } from 'node:dns';
import { and, eq, isNotNull, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs, orgMembers, orgDomains } from '../db/schema/index.js';
import type { Org, OrgDomain, User } from '../db/schema/index.js';
import { generateToken } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { emailDomain, isPublicEmailDomain, normalizeDomain } from './sso-config.js';

// Admin management + eligibility for verified-domain auto-join. Standalone from SSO
// (org_sso_domains), so an org can offer self-serve join without an IdP. Routes keep the
// admin authz + Pro gate; this module owns the data + DNS ownership check.

// DNS TXT record proving domain ownership for auto-join. Deliberately DISTINCT from the
// SSO verification record (`_nijam-sso`), so verifying a domain for one feature never
// silently enables the other.
export function domainTxtName(domain: string): string {
  return `_nijam-verify.${normalizeDomain(domain)}`;
}

export function domainTxtValue(token: string): string {
  return `nijam-domain-verification=${token}`;
}

/** Resolve the domain's TXT records and check the expected verification value is present. */
async function checkDomainOwnership(domain: string, token: string): Promise<boolean> {
  const expected = domainTxtValue(token);
  try {
    const records = await dns.resolveTxt(domainTxtName(domain));
    // Each record is an array of string chunks that must be concatenated.
    return records.some((chunks) => chunks.join('').trim() === expected);
  } catch {
    return false; // NXDOMAIN / no records / DNS error → not verified (yet).
  }
}

/** All domains for an org, oldest first. */
export async function listOrgDomains(orgId: string): Promise<OrgDomain[]> {
  return db
    .select()
    .from(orgDomains)
    .where(eq(orgDomains.orgId, orgId))
    .orderBy(orgDomains.createdAt);
}

/** Add a (company, non-public) domain, unverified + auto-join off until proven and opted in. */
export async function addOrgDomain(orgId: string, rawDomain: string): Promise<OrgDomain> {
  const domain = normalizeDomain(rawDomain);
  if (!domain || !domain.includes('.')) {
    throw new HttpError(400, 'VALIDATION_FAILED', { message: 'Enter a valid domain.', field: 'domain' });
  }
  if (isPublicEmailDomain(domain)) throw new HttpError(400, 'DOMAIN_PUBLIC');

  // Globally unique: another org may already hold this domain (or this org has it).
  const taken = await db.query.orgDomains.findFirst({ where: eq(orgDomains.domain, domain) });
  if (taken) throw new HttpError(409, 'DOMAIN_IN_USE');

  const [row] = await db
    .insert(orgDomains)
    .values({ orgId, domain, verificationToken: generateToken(16) })
    .returning();
  return row!;
}

/** Load an org's domain by id, scoped to the org, or 404. */
async function loadDomain(orgId: string, domainId: string): Promise<OrgDomain> {
  const row = await db.query.orgDomains.findFirst({
    where: and(eq(orgDomains.id, domainId), eq(orgDomains.orgId, orgId)),
  });
  if (!row) throw new HttpError(404, 'DOMAIN_NOT_FOUND');
  return row;
}

/** Run the DNS TXT check for a domain; mark verified on success. Idempotent once verified. */
export async function verifyOrgDomain(orgId: string, domainId: string): Promise<OrgDomain> {
  const row = await loadDomain(orgId, domainId);
  if (row.verifiedAt) return row;
  const ok = await checkDomainOwnership(row.domain, row.verificationToken);
  if (!ok) throw new HttpError(400, 'DOMAIN_VERIFICATION_FAILED');
  const [updated] = await db
    .update(orgDomains)
    .set({ verifiedAt: new Date() })
    .where(eq(orgDomains.id, domainId))
    .returning();
  return updated!;
}

/** Toggle auto-join for a domain. Enabling requires the domain be verified first. */
export async function setOrgDomainAutoJoin(
  orgId: string,
  domainId: string,
  autoJoin: boolean,
): Promise<OrgDomain> {
  const row = await loadDomain(orgId, domainId);
  if (autoJoin && !row.verifiedAt) throw new HttpError(400, 'DOMAIN_NOT_VERIFIED');
  const [updated] = await db
    .update(orgDomains)
    .set({ autoJoin })
    .where(eq(orgDomains.id, domainId))
    .returning();
  return updated!;
}

/** Remove a domain. */
export async function removeOrgDomain(orgId: string, domainId: string): Promise<void> {
  await loadDomain(orgId, domainId);
  await db.delete(orgDomains).where(eq(orgDomains.id, domainId));
}

export type JoinableOrg = { orgId: string; orgName: string; domain: string };

/**
 * Orgs the current user can self-join by verified email domain: their email is verified,
 * its domain matches a verified auto-join domain of a **Pro** org, and they aren't a
 * member yet. Domain is globally unique, so this returns at most one org.
 */
export async function listJoinableOrgs(user: User): Promise<JoinableOrg[]> {
  if (!user.emailVerifiedAt) return [];
  const domain = emailDomain(user.email);
  if (!domain) return [];
  const rows = await db
    .select({ orgId: orgDomains.orgId, orgName: orgs.name, domain: orgDomains.domain })
    .from(orgDomains)
    .innerJoin(orgs, eq(orgs.id, orgDomains.orgId))
    .leftJoin(
      orgMembers,
      and(eq(orgMembers.orgId, orgDomains.orgId), eq(orgMembers.userId, user.id)),
    )
    .where(
      and(
        eq(orgDomains.domain, domain),
        eq(orgDomains.autoJoin, true),
        isNotNull(orgDomains.verifiedAt),
        eq(orgs.plan, 'pro'),
        isNull(orgMembers.id), // not already a member
      ),
    );
  return rows.map((r) => ({ orgId: r.orgId, orgName: r.orgName, domain: r.domain }));
}

/**
 * Assert the user is eligible to join this specific org by verified domain, returning the
 * org. The full gate, re-checked at join time independent of the UI: org exists + is Pro,
 * user's email is verified, and its domain matches a verified auto-join domain of the org.
 */
export async function assertOrgJoinableByUser(orgId: string, user: User): Promise<Org> {
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  if (!user.emailVerifiedAt) throw new HttpError(403, 'ORG_NOT_JOINABLE');
  if (org.plan !== 'pro') throw new HttpError(403, 'ORG_NOT_JOINABLE');
  const domain = emailDomain(user.email);
  if (!domain) throw new HttpError(403, 'ORG_NOT_JOINABLE');
  const match = await db.query.orgDomains.findFirst({
    where: and(
      eq(orgDomains.orgId, orgId),
      eq(orgDomains.domain, domain),
      eq(orgDomains.autoJoin, true),
      isNotNull(orgDomains.verifiedAt),
    ),
  });
  if (!match) throw new HttpError(403, 'ORG_NOT_JOINABLE');
  return org;
}
