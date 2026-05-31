import { z } from '@hono/zod-openapi';
import type { Org } from '../../db/schema/index.js';

export const OrgSummary = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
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

export function serializeOrg(org: Org): z.infer<typeof OrgResponse> {
  return {
    id: org.id,
    name: org.name,
    description: org.description,
    website: org.website,
    contactEmail: org.contactEmail,
    hasLogo: org.logoObjectKey !== null,
    logoUpdatedAt: org.logoUpdatedAt ? org.logoUpdatedAt.toISOString() : null,
  };
}

export function serializeOrgSummary(org: Org): z.infer<typeof OrgSummary> {
  return {
    id: org.id,
    name: org.name,
    hasLogo: org.logoObjectKey !== null,
    logoUpdatedAt: org.logoUpdatedAt ? org.logoUpdatedAt.toISOString() : null,
  };
}

/** Trim a string field; empty/whitespace → null. */
export function blankToNull(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}
