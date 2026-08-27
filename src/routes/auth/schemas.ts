import { z } from '@hono/zod-openapi';

export const UserPublic = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
    name: z.string().nullable(),
    emailVerifiedAt: z.string().datetime().nullable(),
    hasAvatar: z.boolean(),
    avatarUpdatedAt: z.string().datetime().nullable(),
    /** Whether the account has a password set (false for OAuth-only accounts). */
    hasPassword: z.boolean(),
    /** Whether TOTP two-factor authentication is enabled. */
    twoFactorEnabled: z.boolean(),
    /** The org the user most recently opened, drives the post-login landing redirect. */
    lastOrgId: z.string().uuid().nullable(),
    /** Nijam staff. Grants access to the internal tooling (impersonation). */
    isInternal: z.boolean(),
    createdAt: z.string().datetime(),
  })
  .openapi('UserPublic');

export const UpdateMeBody = z
  .object({ name: z.string().max(80).nullish() })
  .openapi('UpdateMeBody');

export const SetLastOrgBody = z
  .object({ orgId: z.string().uuid() })
  .openapi('SetLastOrgBody');

/** Minimal user shape returned by signup (id + email only). */
export const UserMinimal = z
  .object({
    id: z.string().uuid(),
    email: z.string().email(),
  })
  .openapi('UserMinimal');

export const SignupBody = z
  .object({
    email: z.string().email(),
    password: z.string().min(8).max(128),
    name: z.string().min(1).max(80).optional(),
  })
  .openapi('SignupBody');

export const LoginBody = z
  .object({
    email: z.string().email(),
    password: z.string().min(1).max(128),
  })
  .openapi('LoginBody');

export const VerifyEmailBody = z
  .object({
    token: z.string().min(1),
  })
  .openapi('VerifyEmailBody');

export const ResendVerificationBody = z
  .object({
    email: z.string().email(),
  })
  .openapi('ResendVerificationBody');

export const ForgotPasswordBody = z
  .object({
    email: z.string().email(),
  })
  .openapi('ForgotPasswordBody');

export const ResetPasswordBody = z
  .object({
    token: z.string().min(1),
    password: z.string().min(8).max(128),
  })
  .openapi('ResetPasswordBody');

/** Set or change the account password while signed in. `currentPassword` is required
 *  only when the account already has one (omitted when setting the first password). */
export const UpdatePasswordBody = z
  .object({
    currentPassword: z.string().min(1).max(128).optional(),
    newPassword: z.string().min(8).max(128),
  })
  .openapi('UpdatePasswordBody');

export const OAuthAccountInfo = z
  .object({
    provider: z.enum(['google', 'github']),
    email: z.string(),
    createdAt: z.string().datetime(),
  })
  .openapi('OAuthAccountInfo');

export const OAuthAccountsResponse = z
  .object({ accounts: z.array(OAuthAccountInfo) })
  .openapi('OAuthAccountsResponse');

export const AuthOkResponse = z
  .object({ ok: z.literal(true) })
  .openapi('AuthOkResponse');

export const UserResponse = z
  .object({ user: UserPublic })
  .openapi('UserResponse');

/**
 * `/v1/auth/me` only. `impersonation` describes the SESSION rather than the user, so it
 * sits beside `user` instead of on `UserPublic` (which login and the profile mutations
 * also return). Non-null means an internal user is currently signed in as `user`; the
 * actor's email is what the web app's warning bar shows, so the operator can see whose
 * account they will land back in.
 */
export const MeResponse = z
  .object({
    user: UserPublic,
    impersonation: z
      .object({
        actorId: z.string().uuid(),
        actorEmail: z.string().email(),
        /**
         * Seconds until this impersonation session expires, so the UI can run a live
         * countdown and show the true remaining time after a reload.
         *
         * Deliberately a duration, not an absolute timestamp: `sessions.expires_at` is
         * a `timestamp` **without** time zone, so serializing it as an instant is
         * vulnerable to the process-TZ shift (dev IST vs prod UTC). A difference taken
         * between two Dates in the same process cancels that out entirely.
         */
        expiresInSeconds: z.number().int().nonnegative(),
      })
      .nullable(),
  })
  .openapi('MeResponse');
export const SignupResponse = z
  .object({ user: UserMinimal })
  .openapi('SignupResponse');
export const VerifiedResponse = z
  .object({ verified: z.literal(true) })
  .openapi('VerifiedResponse');
export const ResetResponse = z
  .object({ reset: z.literal(true) })
  .openapi('ResetResponse');

// ── Two-factor authentication (TOTP) ─────────────────────────────────────────────

/** Returned by setup: the QR `otpauth://` URI plus the base32 secret for manual entry. */
export const TotpSetupResponse = z
  .object({ otpauthUri: z.string(), secret: z.string() })
  .openapi('TotpSetupResponse');

/** Confirm setup (enable) or step-2 of login: a 6-8 digit TOTP code. */
export const TotpCodeBody = z
  .object({ code: z.string().min(6).max(10) })
  .openapi('TotpCodeBody');

/** The freshly generated one-time recovery codes, shown to the user exactly once. */
export const BackupCodesResponse = z
  .object({ backupCodes: z.array(z.string()) })
  .openapi('BackupCodesResponse');

/** Re-auth for sensitive 2FA changes (disable / regenerate): a password OR a live code. */
export const TotpReauthBody = z
  .object({
    password: z.string().min(1).max(128).optional(),
    code: z.string().min(6).max(10).optional(),
  })
  .openapi('TotpReauthBody');

/** Login step-2 body: the challenge token from step-1 plus a TOTP or backup code. */
export const Login2faBody = z
  .object({
    challengeToken: z.string().min(1),
    code: z.string().min(1).max(20),
  })
  .openapi('Login2faBody');

/** Login step-1 returns this instead of a session when the account has 2FA enabled. */
export const TwoFactorChallengeResponse = z
  .object({ twoFactorRequired: z.literal(true), challengeToken: z.string() })
  .openapi('TwoFactorChallengeResponse');

/** Login step-1 result: a signed-in user, OR a 2FA challenge to complete. */
export const LoginResult = z
  .union([UserResponse, TwoFactorChallengeResponse])
  .openapi('LoginResult');

// ── Account deletion ─────────────────────────────────────────────────────────────

const DeletionBlockingOrg = z.object({
  id: z.string().uuid(),
  name: z.string(),
  memberCount: z.number().int(),
  projectCount: z.number().int(),
});

const DeletionDeletableOrg = z.object({
  id: z.string().uuid(),
  name: z.string(),
  projectCount: z.number().int(),
});

/** Preview of what deleting the account would do, drives the Danger section UI. */
export const DeletabilityResponse = z
  .object({
    canDelete: z.boolean(),
    blockingOrgs: z.array(DeletionBlockingOrg),
    orgsToDelete: z.array(DeletionDeletableOrg),
  })
  .openapi('DeletabilityResponse');

/** Delete the account. `password` is required only when the account has one. */
export const DeleteMeBody = z
  .object({ password: z.string().min(1).max(128).optional() })
  .openapi('DeleteMeBody');

// ── Organizations (the current user's memberships) ───────────────────────────────

const MyOrgMembership = z.object({
  id: z.string().uuid(),
  name: z.string(),
  role: z.enum(['admin', 'member']),
  memberCount: z.number().int(),
  /** True when the user is the org's only admin, they can't leave until they transfer/delete it. */
  isSoleAdmin: z.boolean(),
});

/** The orgs the current user belongs to, with leave-eligibility info. */
export const MyOrganizationsResponse = z
  .object({ organizations: z.array(MyOrgMembership) })
  .openapi('MyOrganizationsResponse');

// ── Pending invitations addressed to the current user ────────────────────────────

const MyInvitation = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  orgName: z.string(),
  role: z.enum(['admin', 'member']),
  invitedByName: z.string().nullable(),
  expiresAt: z.string().datetime(),
});

/** Pending org invitations addressed to the current user's email. */
export const MyInvitationsResponse = z
  .object({ invitations: z.array(MyInvitation) })
  .openapi('MyInvitationsResponse');

/** Result of accepting an invitation: the org the user just joined. */
export const AcceptMyInvitationResponse = z
  .object({ orgId: z.string().uuid(), orgName: z.string() })
  .openapi('AcceptMyInvitationResponse');

// ── Orgs the current user can self-join by verified email domain ──────────────────

const JoinableOrg = z.object({
  orgId: z.string().uuid(),
  orgName: z.string(),
  /** The verified email domain that makes the user eligible. */
  domain: z.string(),
});

/** Orgs whose verified auto-join domain matches the user's verified email. */
export const JoinableOrgsResponse = z
  .object({ organizations: z.array(JoinableOrg) })
  .openapi('JoinableOrgsResponse');
