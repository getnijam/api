import { z } from '@hono/zod-openapi';
import type { OrgDomain } from '../../db/schema/index.js';
import { domainTxtName, domainTxtValue } from '../../services/org-domains.js';

// Admin shapes for verified-domain auto-join. Every mutation returns the full domain
// list, so the client just re-renders it (mirrors the SSO settings routes).

export const OrgDomainItem = z
  .object({
    id: z.string().uuid(),
    domain: z.string(),
    verified: z.boolean(),
    /** Whether verified users on this domain can self-join (admin opt-in; verified only). */
    autoJoin: z.boolean(),
    /** The DNS TXT record name + value the admin must publish to verify ownership. */
    txtName: z.string(),
    txtValue: z.string(),
  })
  .openapi('OrgDomainItem');

export const OrgDomainsResponse = z
  .object({ domains: z.array(OrgDomainItem) })
  .openapi('OrgDomainsResponse');

export const AddOrgDomainBody = z
  .object({ domain: z.string().min(3).max(253) })
  .openapi('AddOrgDomainBody');

export const UpdateOrgDomainBody = z
  .object({ autoJoin: z.boolean() })
  .openapi('UpdateOrgDomainBody');

export function serializeOrgDomain(d: OrgDomain): z.infer<typeof OrgDomainItem> {
  return {
    id: d.id,
    domain: d.domain,
    verified: d.verifiedAt !== null,
    autoJoin: d.autoJoin,
    txtName: domainTxtName(d.domain),
    txtValue: domainTxtValue(d.verificationToken),
  };
}

export function serializeOrgDomains(domains: OrgDomain[]): z.infer<typeof OrgDomainsResponse> {
  return { domains: domains.map(serializeOrgDomain) };
}
