import { z } from '@hono/zod-openapi';
import type { Org } from '../../db/schema/index.js';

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

export const OrgListResponse = z.object({ orgs: z.array(OrgSummary) }).openapi('OrgListResponse');

export const OrgResponse = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    website: z.string().nullable(),
    contactEmail: z.string().nullable(),
    /** Pro billing contact for this org's Polar customer. Admin-only (null for members). */
    billingEmail: z.string().nullable(),
    /** The caller's role in this org, drives admin-only UI. */
    role: z.enum(['admin', 'member']),
    hasLogo: z.boolean(),
    logoUpdatedAt: z.string().datetime().nullable(),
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

/** Set the org's Pro billing contact. Blank clears it (checkout then defaults to the admin's email). */
export const UpdateBillingEmailBody = z
  .object({ billingEmail: z.string().max(320) })
  .openapi('UpdateBillingEmailBody');

/** The org's saved Pro billing contact after an update (null once cleared). */
export const BillingEmailResponse = z
  .object({ billingEmail: z.string().nullable() })
  .openapi('BillingEmailResponse');

export function serializeOrg(org: Org, role: 'admin' | 'member'): z.infer<typeof OrgResponse> {
  return {
    id: org.id,
    name: org.name,
    description: org.description,
    website: org.website,
    contactEmail: org.contactEmail,
    // Billing is admin-gated, so members never see the billing contact.
    billingEmail: role === 'admin' ? org.billingEmail : null,
    role,
    hasLogo: org.logoObjectKey !== null,
    logoUpdatedAt: org.logoUpdatedAt ? org.logoUpdatedAt.toISOString() : null,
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

/** Plan, usage, and limits for an org's billing settings page. */
export const BillingResponse = z
  .object({
    plan: z.string(), // 'free' | 'pro'
    /** Pro org with bring-your-own-cloud active: not metered, pays the flat base. */
    byoc: z.boolean(),
    status: z.string().nullable(), // Polar subscription status, or null on Free
    /** Pro billing contact for this org's Polar customer. Admin-only (null for members). */
    billingEmail: z.string().nullable(),
    retentionDays: z.number().int().nullable(),
    /** `credits` is the billable unit (1 credit = 1 Playwright test = 100 pytest/Vitest
     *  tests); `tests` is the raw count, shown as secondary info. */
    usage: z.object({ credits: z.number(), tests: z.number().int(), seats: z.number().int() }),
    /** `null` means unlimited (`seats` on Pro; `credits` on BYOC). */
    limits: z.object({ credits: z.number().int().nullable(), seats: z.number().int().nullable() }),
    /** Estimated charge for the current period, in cents (0 on Free). Null for non-admins. */
    estimateCents: z.number().int().nullable(),
    /** When the current usage window rolls over (next anniversary of the org's creation day). */
    resetsAt: z.string().datetime(),
    /** A Free org at/over its monthly credit limit (drives the usage banner). */
    over: z.boolean(),
    /** Whether caps actually block ingestion right now (`BILLING_ENFORCED`). */
    enforced: z.boolean(),
  })
  .openapi('BillingResponse');

/** A hosted Polar URL (checkout or customer portal) for the client to redirect to. */
export const BillingRedirectResponse = z
  .object({ url: z.string().url() })
  .openapi('BillingRedirectResponse');
