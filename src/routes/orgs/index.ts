import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerListOrgs } from './list-orgs.js';
import { registerCreateOrg } from './create-org.js';
import { registerGetOrg } from './get-org.js';
import { registerUpdateOrg } from './update-org.js';
import { registerUploadOrgLogo } from './upload-logo.js';
import { registerDeleteOrgLogo } from './delete-logo.js';
import { registerGetOrgLogo } from './get-logo.js';
import { registerListOrgMembers } from './list-members.js';
import { registerRemoveOrgMember } from './remove-member.js';
import { registerListOrgInvitations } from './list-invitations.js';
import { registerCreateOrgInvitation } from './create-invitation.js';
import { registerRevokeOrgInvitation } from './revoke-invitation.js';
import { registerPreviewInvitation } from './preview-invitation.js';
import { registerAcceptInvitation } from './accept-invitation.js';
import { registerGetOrgBilling } from './get-billing.js';
import { registerCreateBillingCheckout } from './billing-checkout.js';
import { registerCreateBillingPortal } from './billing-portal.js';

export function registerOrgRoutes(app: OpenAPIHono<AppEnv>): void {
  registerListOrgs(app);
  registerCreateOrg(app);
  registerGetOrg(app);
  registerUpdateOrg(app);
  registerUploadOrgLogo(app);
  registerDeleteOrgLogo(app);
  registerGetOrgLogo(app);
  registerListOrgMembers(app);
  registerRemoveOrgMember(app);
  registerListOrgInvitations(app);
  registerCreateOrgInvitation(app);
  registerRevokeOrgInvitation(app);
  registerPreviewInvitation(app);
  registerAcceptInvitation(app);
  registerGetOrgBilling(app);
  registerCreateBillingCheckout(app);
  registerCreateBillingPortal(app);
}
