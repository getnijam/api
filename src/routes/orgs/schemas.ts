import { z } from '@hono/zod-openapi';
import type { Org } from '../../db/schema/index.js';
import { isSsoAutoJoinOrg } from '../../lib/sso.js';

export const OrgSummary = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    /** The caller's role in this org. */
    role: z.enum(['admin', 'member']),
    hasLogo: z.boolean(),
    logoUpdatedAt: z.string().datetime().nullable(),
  })
  .openapi('OrgSummary');

export const OrgListResponse = z
  .object({
    orgs: z.array(OrgSummary),
    /** False when this account has created as many organizations as the instance allows. */
    canCreate: z.boolean(),
  })
  .openapi('OrgListResponse');

export const OrgResponse = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    website: z.string().nullable(),
    contactEmail: z.string().nullable(),
    /** The caller's role in this org, drives admin-only UI. */
    role: z.enum(['admin', 'member']),
    hasLogo: z.boolean(),
    logoUpdatedAt: z.string().datetime().nullable(),
    /** True when this is the org `SSO_AUTO_JOIN_ORG_ID` names: people who sign in through the provider join it. */
    ssoAutoJoin: z.boolean(),
  })
  .openapi('OrgResponse');

export const CreateOrgBody = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000).optional(),
    website: z.string().max(500).optional(),
    contactEmail: z.string().max(320).optional(),
  })
  .openapi('CreateOrgBody');

export const UpdateOrgBody = z
  .object({
    name: z.string().min(1).max(120),
    description: z.string().max(2000).optional(),
    website: z.string().max(500).optional(),
    contactEmail: z.string().max(320).optional(),
  })
  .openapi('UpdateOrgBody');

export function serializeOrg(org: Org, role: 'admin' | 'member'): z.infer<typeof OrgResponse> {
  return {
    id: org.id,
    name: org.name,
    description: org.description,
    website: org.website,
    contactEmail: org.contactEmail,
    role,
    hasLogo: org.logoObjectKey !== null,
    logoUpdatedAt: org.logoUpdatedAt ? org.logoUpdatedAt.toISOString() : null,
    ssoAutoJoin: isSsoAutoJoinOrg(org.id),
  };
}

export function serializeOrgSummary(
  org: Org,
  role: 'admin' | 'member',
): z.infer<typeof OrgSummary> {
  return {
    id: org.id,
    name: org.name,
    role,
    hasLogo: org.logoObjectKey !== null,
    logoUpdatedAt: org.logoUpdatedAt ? org.logoUpdatedAt.toISOString() : null,
  };
}

/** Trim a string field; empty/whitespace → null. */
export function blankToNull(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** This cycle's usage for an org, against the instance limit. */
export const UsageResponse = z
  .object({
    /** Test results stored this cycle. Retries and shards count. */
    tests: z.number().int(),
    /** `MAX_TESTS_PER_MONTH`, or null when the instance has no limit. */
    limit: z.number().int().nullable(),
    /** At or over the limit: new results are refused until `resetsAt`. */
    over: z.boolean(),
    periodStart: z.string().datetime(),
    /** When the cycle rolls over (the next anniversary of the org's creation day). */
    resetsAt: z.string().datetime(),
    members: z.number().int(),
    pendingInvites: z.number().int(),
  })
  .openapi('UsageResponse');
