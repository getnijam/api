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
    createdAt: z.string().datetime(),
  })
  .openapi('UserPublic');

export const UpdateMeBody = z
  .object({ name: z.string().max(80).nullish() })
  .openapi('UpdateMeBody');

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

export const AuthOkResponse = z.object({ ok: z.literal(true) }).openapi('AuthOkResponse');

export const UserResponse = z.object({ user: UserPublic }).openapi('UserResponse');
export const SignupResponse = z.object({ user: UserMinimal }).openapi('SignupResponse');
export const VerifiedResponse = z.object({ verified: z.literal(true) }).openapi('VerifiedResponse');
export const ResetResponse = z.object({ reset: z.literal(true) }).openapi('ResetResponse');
