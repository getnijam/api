import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerSignup } from './signup.js';
import { registerLogin } from './login.js';
import { registerLogout } from './logout.js';
import { registerVerifyEmail } from './verify-email.js';
import { registerResendVerification } from './resend-verification.js';
import { registerForgotPassword } from './forgot-password.js';
import { registerResetPassword } from './reset-password.js';
import { registerOAuthRoutes } from './oauth.js';
import { registerOAuthAccounts } from './oauth-accounts.js';
import { registerUpdatePassword } from './update-password.js';
import { registerMe } from './me.js';
import { registerUpdateMe } from './update-me.js';
import { registerUploadMyAvatar } from './upload-avatar.js';
import { registerDeleteMyAvatar } from './delete-avatar.js';
import { registerGetUserAvatar } from './get-avatar.js';

/** Register every auth route on the app. */
export function registerAuthRoutes(app: OpenAPIHono<AppEnv>): void {
  registerSignup(app);
  registerLogin(app);
  registerLogout(app);
  registerVerifyEmail(app);
  registerResendVerification(app);
  registerForgotPassword(app);
  registerResetPassword(app);
  registerOAuthRoutes(app);
  registerOAuthAccounts(app);
  registerUpdatePassword(app);
  registerMe(app);
  registerUpdateMe(app);
  registerUploadMyAvatar(app);
  registerDeleteMyAvatar(app);
  registerGetUserAvatar(app);
}
