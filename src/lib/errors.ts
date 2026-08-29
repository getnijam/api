import { z } from '@hono/zod-openapi';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export const ErrorCodes = {
  // Validation
  VALIDATION_FAILED: 'VALIDATION_FAILED',

  // Auth - signup
  EMAIL_ALREADY_EXISTS: 'EMAIL_ALREADY_EXISTS',
  WEAK_PASSWORD: 'WEAK_PASSWORD',

  // Auth - login
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_NOT_VERIFIED: 'EMAIL_NOT_VERIFIED',

  // Auth - verification
  VERIFICATION_TOKEN_INVALID: 'VERIFICATION_TOKEN_INVALID',
  VERIFICATION_TOKEN_EXPIRED: 'VERIFICATION_TOKEN_EXPIRED',
  VERIFICATION_TOKEN_USED: 'VERIFICATION_TOKEN_USED',

  // Auth - password reset
  RESET_TOKEN_INVALID: 'RESET_TOKEN_INVALID',
  RESET_TOKEN_EXPIRED: 'RESET_TOKEN_EXPIRED',
  RESET_TOKEN_USED: 'RESET_TOKEN_USED',

  // Auth - social login (Google / GitHub OAuth)
  OAUTH_NOT_CONFIGURED: 'OAUTH_NOT_CONFIGURED',
  WRONG_PASSWORD: 'WRONG_PASSWORD',
  LAST_LOGIN_METHOD: 'LAST_LOGIN_METHOD',
  OAUTH_ACCOUNT_IN_USE: 'OAUTH_ACCOUNT_IN_USE',

  // Auth - two-factor (TOTP)
  TOTP_ALREADY_ENABLED: 'TOTP_ALREADY_ENABLED',
  TOTP_NOT_SETUP: 'TOTP_NOT_SETUP',
  TOTP_NOT_ENABLED: 'TOTP_NOT_ENABLED',
  INVALID_TOTP_CODE: 'INVALID_TOTP_CODE',
  TWO_FACTOR_CHALLENGE_INVALID: 'TWO_FACTOR_CHALLENGE_INVALID',

  // Auth - account deletion
  SOLE_ORG_ADMIN: 'SOLE_ORG_ADMIN',

  // Session
  UNAUTHORIZED: 'UNAUTHORIZED',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  FORBIDDEN: 'FORBIDDEN',

  // Internal - impersonation
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  IMPERSONATION_SELF: 'IMPERSONATION_SELF',
  IMPERSONATION_TARGET_INTERNAL: 'IMPERSONATION_TARGET_INTERNAL',
  ALREADY_IMPERSONATING: 'ALREADY_IMPERSONATING',
  NOT_IMPERSONATING: 'NOT_IMPERSONATING',
  IMPERSONATION_FORBIDDEN: 'IMPERSONATION_FORBIDDEN',

  // Orgs
  ORG_NOT_FOUND: 'ORG_NOT_FOUND',
  ORG_HAS_PROJECTS: 'ORG_HAS_PROJECTS',
  ASSET_DELETE_FAILED: 'ASSET_DELETE_FAILED',
  LOGO_INVALID_TYPE: 'LOGO_INVALID_TYPE',
  LOGO_TOO_LARGE: 'LOGO_TOO_LARGE',
  LOGO_UPLOAD_FAILED: 'LOGO_UPLOAD_FAILED',
  LOGO_NOT_FOUND: 'LOGO_NOT_FOUND',

  // User profile / avatar
  AVATAR_INVALID_TYPE: 'AVATAR_INVALID_TYPE',
  AVATAR_TOO_LARGE: 'AVATAR_TOO_LARGE',
  AVATAR_UPLOAD_FAILED: 'AVATAR_UPLOAD_FAILED',
  AVATAR_NOT_FOUND: 'AVATAR_NOT_FOUND',

  // Org members / invitations
  MEMBER_NOT_FOUND: 'MEMBER_NOT_FOUND',
  CANNOT_REMOVE_SELF: 'CANNOT_REMOVE_SELF',
  LAST_ADMIN: 'LAST_ADMIN',
  ALREADY_MEMBER: 'ALREADY_MEMBER',
  INVITE_NOT_FOUND: 'INVITE_NOT_FOUND',
  INVITE_EXPIRED: 'INVITE_EXPIRED',
  INVITE_EMAIL_MISMATCH: 'INVITE_EMAIL_MISMATCH',

  // Projects
  PROJECT_NOT_FOUND: 'PROJECT_NOT_FOUND',

  // Secret keys (ingest + read credentials)
  SECRET_KEY_NOT_FOUND: 'SECRET_KEY_NOT_FOUND',
  INGEST_UNAUTHORIZED: 'INGEST_UNAUTHORIZED',
  INGEST_KEY_REQUIRED: 'INGEST_KEY_REQUIRED',
  READ_KEY_REQUIRED: 'READ_KEY_REQUIRED',

  // Runs / artifacts
  RUN_NOT_FOUND: 'RUN_NOT_FOUND',
  EXECUTION_NOT_FOUND: 'EXECUTION_NOT_FOUND',
  TEST_NOT_FOUND: 'TEST_NOT_FOUND',
  SOURCE_NOT_FOUND: 'SOURCE_NOT_FOUND',
  TRACE_TOO_LARGE: 'TRACE_TOO_LARGE',
  TRACE_UPLOAD_FAILED: 'TRACE_UPLOAD_FAILED',
  ARTIFACT_INVALID_KIND: 'ARTIFACT_INVALID_KIND',
  ARTIFACT_TOO_LARGE: 'ARTIFACT_TOO_LARGE',
  ARTIFACT_UPLOAD_FAILED: 'ARTIFACT_UPLOAD_FAILED',
  ARTIFACT_NOT_FOUND: 'ARTIFACT_NOT_FOUND',

  // Integrations, Slack
  SLACK_NOT_CONFIGURED: 'SLACK_NOT_CONFIGURED',
  SLACK_NOT_CONNECTED: 'SLACK_NOT_CONNECTED',
  SLACK_STATE_INVALID: 'SLACK_STATE_INVALID',
  SLACK_AUTH_FAILED: 'SLACK_AUTH_FAILED',
  SLACK_API_ERROR: 'SLACK_API_ERROR',

  // SSO (per-org enterprise OIDC), admin config
  SSO_REQUIRES_PRO: 'SSO_REQUIRES_PRO',
  SSO_ENFORCED: 'SSO_ENFORCED',
  SSO_NOT_CONFIGURED: 'SSO_NOT_CONFIGURED',
  SSO_DISCOVERY_FAILED: 'SSO_DISCOVERY_FAILED',
  SSO_DOMAIN_PUBLIC: 'SSO_DOMAIN_PUBLIC',
  SSO_DOMAIN_IN_USE: 'SSO_DOMAIN_IN_USE',
  SSO_DOMAIN_NOT_FOUND: 'SSO_DOMAIN_NOT_FOUND',
  SSO_DOMAIN_VERIFICATION_FAILED: 'SSO_DOMAIN_VERIFICATION_FAILED',

  // Verified email domains (shared by SSO + verified-domain auto-join)
  DOMAIN_REQUIRES_PRO: 'DOMAIN_REQUIRES_PRO',
  DOMAIN_PUBLIC: 'DOMAIN_PUBLIC',
  DOMAIN_IN_USE: 'DOMAIN_IN_USE',
  DOMAIN_NOT_FOUND: 'DOMAIN_NOT_FOUND',
  DOMAIN_VERIFICATION_FAILED: 'DOMAIN_VERIFICATION_FAILED',
  DOMAIN_NOT_VERIFIED: 'DOMAIN_NOT_VERIFIED',
  ORG_NOT_JOINABLE: 'ORG_NOT_JOINABLE',

  // Integrations, GitHub
  GITHUB_NOT_CONFIGURED: 'GITHUB_NOT_CONFIGURED',
  GITHUB_NOT_CONNECTED: 'GITHUB_NOT_CONNECTED',
  GITHUB_STATE_INVALID: 'GITHUB_STATE_INVALID',
  GITHUB_INSTALL_FAILED: 'GITHUB_INSTALL_FAILED',
  GITHUB_API_ERROR: 'GITHUB_API_ERROR',

  // Integrations, GitLab
  GITLAB_NOT_CONFIGURED: 'GITLAB_NOT_CONFIGURED',
  GITLAB_NOT_CONNECTED: 'GITLAB_NOT_CONNECTED',
  GITLAB_STATE_INVALID: 'GITLAB_STATE_INVALID',
  GITLAB_AUTH_FAILED: 'GITLAB_AUTH_FAILED',
  GITLAB_REAUTH_REQUIRED: 'GITLAB_REAUTH_REQUIRED',
  GITLAB_API_ERROR: 'GITLAB_API_ERROR',

  // Billing / plan limits
  USAGE_LIMIT_REACHED: 'USAGE_LIMIT_REACHED',
  SEAT_LIMIT_REACHED: 'SEAT_LIMIT_REACHED',
  ORG_LIMIT_REACHED: 'ORG_LIMIT_REACHED',
  BILLING_NOT_CONFIGURED: 'BILLING_NOT_CONFIGURED',
  BILLING_EMAIL_TAKEN: 'BILLING_EMAIL_TAKEN',

  // BYOC (bring your own cloud), admin config
  BYOC_REQUIRES_PRO: 'BYOC_REQUIRES_PRO',
  BYOC_ORG_NOT_EMPTY: 'BYOC_ORG_NOT_EMPTY',
  BYOC_INVALID_CONFIG: 'BYOC_INVALID_CONFIG',
  BYOC_BUNDLE_REQUIRED: 'BYOC_BUNDLE_REQUIRED',
  BYOC_HOST_NOT_ALLOWED: 'BYOC_HOST_NOT_ALLOWED',
  BYOC_DB_CONNECTION_FAILED: 'BYOC_DB_CONNECTION_FAILED',
  BYOC_STORAGE_CONNECTION_FAILED: 'BYOC_STORAGE_CONNECTION_FAILED',
  BYOC_NOT_CONFIGURED: 'BYOC_NOT_CONFIGURED',

  // Generic
  RATE_LIMITED: 'RATE_LIMITED',
  NOT_FOUND: 'NOT_FOUND',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

/** Canonical user-facing copy per code. Safe to render directly in the UI. */
export const ErrorMessages: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Some of the information you entered is invalid.',
  EMAIL_ALREADY_EXISTS: 'An account with this email already exists.',
  WEAK_PASSWORD: 'Password must be at least 8 characters.',
  INVALID_CREDENTIALS: 'Incorrect email or password.',
  EMAIL_NOT_VERIFIED:
    "Please verify your email before signing in. We've sent a new verification link to your inbox.",
  VERIFICATION_TOKEN_INVALID: 'This verification link is invalid. Please request a new one.',
  VERIFICATION_TOKEN_EXPIRED: 'This verification link has expired. Please request a new one.',
  VERIFICATION_TOKEN_USED: 'This verification link has already been used. You can sign in now.',
  RESET_TOKEN_INVALID: 'This password reset link is invalid. Please request a new one.',
  RESET_TOKEN_EXPIRED: 'This password reset link has expired. Please request a new one.',
  RESET_TOKEN_USED: 'This password reset link has already been used. Please request a new one.',
  OAUTH_NOT_CONFIGURED: 'Social login is not available right now. Please try again later.',
  WRONG_PASSWORD: 'Your current password is incorrect.',
  LAST_LOGIN_METHOD:
    "This is your only way to sign in, set a password or link another provider before removing it.",
  OAUTH_ACCOUNT_IN_USE: 'That account is already linked to a different Nijam user.',
  TOTP_ALREADY_ENABLED: 'Two-factor authentication is already enabled on your account.',
  TOTP_NOT_SETUP: 'Start two-factor setup before confirming a code.',
  TOTP_NOT_ENABLED: 'Two-factor authentication is not enabled on your account.',
  INVALID_TOTP_CODE: "That code isn't valid. Check your authenticator app and try again.",
  TWO_FACTOR_CHALLENGE_INVALID: 'This sign-in attempt has expired. Please sign in again.',
  SOLE_ORG_ADMIN:
    "You're the only admin of an organization with other members. Make someone else an admin (or delete the organization) before deleting your account.",
  UNAUTHORIZED: 'Please sign in to continue.',
  SESSION_EXPIRED: 'Your session has expired. Please sign in again.',
  FORBIDDEN: "You don't have permission to do this. Ask an organization admin.",
  USER_NOT_FOUND: 'We could not find that user.',
  IMPERSONATION_SELF: "You're already signed in as that user.",
  IMPERSONATION_TARGET_INTERNAL: 'You cannot impersonate another internal user.',
  ALREADY_IMPERSONATING: 'Stop the current impersonation session first.',
  NOT_IMPERSONATING: 'This session is not an impersonation session.',
  IMPERSONATION_FORBIDDEN: 'This action is not available while impersonating a user.',
  ORG_NOT_FOUND: 'We could not find that organization.',
  ORG_HAS_PROJECTS:
    'Delete all projects in this organization before deleting the organization itself.',
  ASSET_DELETE_FAILED: "We couldn't remove all stored files. Nothing was deleted, please try again.",
  LOGO_INVALID_TYPE: 'The logo must be a PNG, JPEG, or WebP image.',
  LOGO_TOO_LARGE: 'The logo image is too large (max 2 MB).',
  LOGO_UPLOAD_FAILED: 'We could not store the logo. Please try again.',
  LOGO_NOT_FOUND: 'This organization has no logo.',
  AVATAR_INVALID_TYPE: 'Your picture must be a PNG, JPEG, or WebP image.',
  AVATAR_TOO_LARGE: 'That image is too large (max 2 MB).',
  AVATAR_UPLOAD_FAILED: 'We could not store your picture. Please try again.',
  AVATAR_NOT_FOUND: 'This user has no picture.',
  MEMBER_NOT_FOUND: 'We could not find that member.',
  CANNOT_REMOVE_SELF: "You can't remove yourself from the organization.",
  LAST_ADMIN: 'An organization must always have at least one admin.',
  ALREADY_MEMBER: 'That person is already a member of this organization.',
  INVITE_NOT_FOUND: 'This invitation link is invalid. Please ask for a new one.',
  INVITE_EXPIRED: 'This invitation has expired. Please ask for a new one.',
  INVITE_EMAIL_MISMATCH: 'This invitation was sent to a different email address.',
  PROJECT_NOT_FOUND: 'We could not find that project.',
  SECRET_KEY_NOT_FOUND: 'We could not find that secret key.',
  INGEST_UNAUTHORIZED: 'Invalid or missing API key.',
  INGEST_KEY_REQUIRED:
    'This is a read key, uploads need an ingestion key (nij_sk_…). Create one in your dashboard.',
  READ_KEY_REQUIRED:
    'This is an ingestion key, it can only upload, never read. Create a read key (nij_rk_…) in your dashboard for the MCP server.',
  RUN_NOT_FOUND: 'We could not find that test run.',
  EXECUTION_NOT_FOUND: 'We could not find that test execution.',
  TEST_NOT_FOUND: 'We could not find that test.',
  SOURCE_NOT_FOUND: 'We could not find that source file.',
  TRACE_TOO_LARGE: 'This trace file is too large to upload.',
  TRACE_UPLOAD_FAILED: 'We could not store the trace file. Please try again.',
  ARTIFACT_INVALID_KIND: 'Unsupported artifact kind.',
  ARTIFACT_TOO_LARGE: 'This artifact is too large to upload.',
  ARTIFACT_UPLOAD_FAILED: 'We could not store the artifact. Please try again.',
  ARTIFACT_NOT_FOUND: 'We could not find that artifact.',
  SLACK_NOT_CONFIGURED: 'Slack is not available right now. Please try again later.',
  SLACK_NOT_CONNECTED: 'Connect a Slack workspace first.',
  SLACK_STATE_INVALID: 'This Slack connection link is invalid or has expired. Please try again.',
  SLACK_AUTH_FAILED: "We couldn't connect to Slack. Please try again.",
  SLACK_API_ERROR: "Slack returned an error. Please try again.",
  SSO_REQUIRES_PRO: 'Single sign-on is a Pro feature. Upgrade your organization to Pro to enable it.',
  SSO_ENFORCED:
    'Your organization requires single sign-on. Please sign in with your work email via SSO.',
  SSO_NOT_CONFIGURED: 'Single sign-on is not set up for this organization.',
  SSO_DISCOVERY_FAILED:
    "We couldn't reach that identity provider. Double-check the issuer URL and try again.",
  SSO_DOMAIN_PUBLIC: 'You can only verify a company email domain, not a public one (e.g. gmail.com).',
  SSO_DOMAIN_IN_USE: 'That email domain is already claimed by another organization.',
  SSO_DOMAIN_NOT_FOUND: 'We could not find that domain.',
  SSO_DOMAIN_VERIFICATION_FAILED:
    "We couldn't find the verification TXT record yet. DNS changes can take a few minutes to propagate.",
  DOMAIN_REQUIRES_PRO:
    'Verified domains are a Pro feature. Upgrade your organization to Pro to add and verify domains.',
  DOMAIN_PUBLIC: 'You can only verify a company email domain, not a public one (e.g. gmail.com).',
  DOMAIN_IN_USE: 'That email domain is already claimed by another organization.',
  DOMAIN_NOT_FOUND: 'We could not find that domain.',
  DOMAIN_VERIFICATION_FAILED:
    "We couldn't find the verification TXT record yet. DNS changes can take a few minutes to propagate.",
  DOMAIN_NOT_VERIFIED: 'Verify the domain before turning on auto-join for it.',
  ORG_NOT_JOINABLE: "You're not eligible to join this organization.",
  GITHUB_NOT_CONFIGURED: 'GitHub is not available right now. Please try again later.',
  GITHUB_NOT_CONNECTED: 'Install the Nijam GitHub App for this organization first.',
  GITHUB_STATE_INVALID: 'This GitHub connection link is invalid or has expired. Please try again.',
  GITHUB_INSTALL_FAILED: "We couldn't finish connecting GitHub. Please try again.",
  GITHUB_API_ERROR: 'GitHub returned an error. Please try again.',

  GITLAB_NOT_CONFIGURED: 'GitLab is not available right now. Please try again later.',
  GITLAB_NOT_CONNECTED: 'Connect GitLab for this organization first.',
  GITLAB_STATE_INVALID: 'This GitLab connection link is invalid or has expired. Please try again.',
  GITLAB_AUTH_FAILED: "We couldn't finish connecting GitLab. Please try again.",
  GITLAB_REAUTH_REQUIRED: 'The GitLab connection has expired. Reconnect GitLab to keep posting.',
  GITLAB_API_ERROR: 'GitLab returned an error. Please try again.',
  USAGE_LIMIT_REACHED:
    "You've reached the Free plan's monthly test limit. Upgrade to Pro to keep reporting.",
  SEAT_LIMIT_REACHED:
    'The Free plan is limited to 3 members. Upgrade to Pro for unlimited members.',
  ORG_LIMIT_REACHED: 'You can create up to 2 organizations per account.',
  BILLING_NOT_CONFIGURED: 'Billing is not available right now. Please try again later.',
  BILLING_EMAIL_TAKEN:
    'This billing email is already used by another organization. Set a different billing email in this organization\'s billing settings, then try upgrading again.',
  BYOC_REQUIRES_PRO:
    'Bring your own cloud is a Pro feature. Upgrade your organization to Pro to enable it.',
  BYOC_ORG_NOT_EMPTY:
    'Bring your own cloud can only be enabled on an organization with no projects yet. Set it up before creating projects, or contact us to migrate existing data.',
  BYOC_INVALID_CONFIG: 'The bring-your-own-cloud configuration is incomplete or invalid.',
  BYOC_BUNDLE_REQUIRED:
    'Bring your own cloud requires both a database and storage. Configure them together, or use the managed cloud.',
  BYOC_HOST_NOT_ALLOWED:
    'That host is not allowed. Your database and storage must be reachable at a public address, not a private, loopback, or link-local one.',
  BYOC_DB_CONNECTION_FAILED:
    'Could not connect to the provided database. Check the connection string and that the database is reachable with create-table privileges.',
  BYOC_STORAGE_CONNECTION_FAILED:
    'Could not access the provided storage bucket. Check the bucket name, region, and credentials.',
  BYOC_NOT_CONFIGURED: 'This organization has no bring-your-own-cloud configuration.',
  RATE_LIMITED: 'Too many attempts. Please try again in a few minutes.',
  NOT_FOUND: 'The requested resource was not found.',
  INTERNAL_ERROR: 'Something went wrong on our end. Please try again.',
};

export const ApiErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'INVALID_CREDENTIALS' }),
      message: z.string().openapi({ example: 'Incorrect email or password.' }),
      field: z.string().optional(),
      details: z.unknown().optional(),
    }),
  })
  .openapi('ApiError');

export type ApiError = z.infer<typeof ApiErrorSchema>;

export type ApiErrorOptions = {
  message?: string;
  field?: string;
  details?: unknown;
};

/** Build the standard error envelope. Defaults the message to the canonical copy for the code. */
export function apiError(code: ErrorCode, opts: ApiErrorOptions = {}): ApiError {
  const error: ApiError['error'] = {
    code,
    message: opts.message ?? ErrorMessages[code],
  };
  if (opts.field !== undefined) error.field = opts.field;
  if (opts.details !== undefined) error.details = opts.details;
  return { error };
}

/** Throwable error that the global handler renders into the standard envelope. */
export class HttpError extends Error {
  constructor(
    public readonly status: ContentfulStatusCode,
    public readonly code: ErrorCode,
    public readonly options: ApiErrorOptions = {},
  ) {
    super(options.message ?? ErrorMessages[code]);
    this.name = 'HttpError';
  }

  toEnvelope(): ApiError {
    return apiError(this.code, this.options);
  }
}
