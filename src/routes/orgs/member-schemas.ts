import { z } from '@hono/zod-openapi';
import type { OrgInvitation } from '../../db/schema/index.js';
import type {
  MemberRow,
  InvitePreview,
  InviteStatus,
} from '../../services/org-invite.js';

export const MemberSummary = z
  .object({
    userId: z.string().uuid(),
    email: z.string(),
    name: z.string().nullable(),
    role: z.enum(['admin', 'member']),
    hasAvatar: z.boolean(),
    avatarUpdatedAt: z.string().datetime().nullable(),
    joinedAt: z.string().datetime(),
  })
  .openapi('MemberSummary');

export const MemberListResponse = z
  .object({ members: z.array(MemberSummary) })
  .openapi('MemberListResponse');

export const InvitationSummary = z
  .object({
    id: z.string().uuid(),
    email: z.string(),
    role: z.enum(['admin', 'member']),
    invitedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    status: z.enum(['pending', 'expired', 'rejected']),
  })
  .openapi('InvitationSummary');

export const InvitationListResponse = z
  .object({ invitations: z.array(InvitationSummary) })
  .openapi('InvitationListResponse');

export const CreateInviteBody = z
  .object({
    email: z.string().email().max(320),
    role: z.enum(['admin', 'member']).optional().default('member'),
  })
  .openapi('CreateInviteBody');

export const InvitePreviewResponse = z
  .object({
    orgId: z.string().uuid(),
    orgName: z.string(),
    email: z.string(),
    status: z.enum(['pending', 'expired', 'accepted', 'rejected']),
  })
  .openapi('InvitePreviewResponse');

export const AcceptInviteResponse = z
  .object({ orgId: z.string().uuid(), orgName: z.string() })
  .openapi('AcceptInviteResponse');

export const UpdateMemberRoleBody = z
  .object({ role: z.enum(['admin', 'member']) })
  .openapi('UpdateMemberRoleBody');

export const OkResponse = z.object({ ok: z.boolean() }).openapi('OkResponse');

export function serializeMember(m: MemberRow): z.infer<typeof MemberSummary> {
  return {
    userId: m.userId,
    email: m.email,
    name: m.name,
    role: m.role,
    hasAvatar: m.avatarObjectKey !== null,
    avatarUpdatedAt: m.avatarUpdatedAt ? m.avatarUpdatedAt.toISOString() : null,
    joinedAt: m.joinedAt.toISOString(),
  };
}

function invitationStatus(
  inv: OrgInvitation,
): 'pending' | 'expired' | 'rejected' {
  // listInvites only returns un-accepted rows. A declined invite is kept (rejectedAt
  // set) so the admin sees it and can re-invite; rejection wins over expiry.
  if (inv.rejectedAt) return 'rejected';
  if (inv.expiresAt < new Date()) return 'expired';
  return 'pending';
}

export function serializeInvitation(
  inv: OrgInvitation,
): z.infer<typeof InvitationSummary> {
  const status = invitationStatus(inv);
  return {
    id: inv.id,
    email: inv.email,
    role: inv.role,
    invitedAt: inv.createdAt.toISOString(),
    expiresAt: inv.expiresAt.toISOString(),
    status,
  };
}

export function serializeInvitePreview(
  p: InvitePreview,
): z.infer<typeof InvitePreviewResponse> {
  return {
    orgId: p.orgId,
    orgName: p.orgName,
    email: p.email,
    status: p.status as InviteStatus,
  };
}
