import type { User } from '../db/schema/index.js';

export type PublicUser = {
  id: string;
  email: string;
  name: string | null;
  emailVerifiedAt: string | null;
  hasAvatar: boolean;
  avatarUpdatedAt: string | null;
  hasPassword: boolean;
  twoFactorEnabled: boolean;
  lastOrgId: string | null;
  isInternal: boolean;
  createdAt: string;
};

/** Strip the password hash and other internals before sending a user to the client. */
export function publicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    emailVerifiedAt: user.emailVerifiedAt
      ? user.emailVerifiedAt.toISOString()
      : null,
    hasAvatar: user.avatarObjectKey !== null,
    avatarUpdatedAt: user.avatarUpdatedAt
      ? user.avatarUpdatedAt.toISOString()
      : null,
    // Drives the UI's "set a password" vs "change password" + unlink-safety hints.
    hasPassword: user.passwordHash !== null,
    twoFactorEnabled: user.totpEnabledAt !== null,
    lastOrgId: user.lastOrgId,
    // Nijam staff flag. Safe to expose: it's the caller's own account, and the web app
    // needs it to decide whether to render the impersonation control at all.
    isInternal: user.isInternal,
    createdAt: user.createdAt.toISOString(),
  };
}
