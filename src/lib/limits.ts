import { db } from '../db/client.js';
import { envBoolean, envPositiveInt } from './env.js';

/**
 * Instance limits. There are no plans: the only limits in the codebase are these
 * optional env values, and a limit is enforced exactly when its variable is set.
 * A self-hosted instance sets nothing and has no limits.
 */
export interface InstanceLimits {
  /** `MAX_TESTS_PER_MONTH`: test results one organization may report per monthly cycle. */
  testsPerMonth: number | null;
  /** `MAX_ORGS_PER_USER`: organizations one account may create. Joining is never limited. */
  orgsPerUser: number | null;
  /** `SIGNUP_DISABLED`: accounts come only from an invitation or single sign-on. */
  signupDisabled: boolean;
}

let cached: InstanceLimits | undefined;

/** Parsed once. Throws `ConfigError` on a malformed value, so call it at boot. */
export function instanceLimits(): InstanceLimits {
  cached ??= {
    testsPerMonth: envPositiveInt('MAX_TESTS_PER_MONTH'),
    orgsPerUser: envPositiveInt('MAX_ORGS_PER_USER'),
    signupDisabled: envBoolean('SIGNUP_DISABLED'),
  };
  return cached;
}

export function maxTestsPerMonth(): number | null {
  return instanceLimits().testsPerMonth;
}

export function maxOrgsPerUser(): number | null {
  return instanceLimits().orgsPerUser;
}

// Once an account has been seen there is nothing left to ask the database.
let sawAccount = false;

/**
 * Whether someone may register on their own. Open when `SIGNUP_DISABLED` is unset, and
 * also while the instance has no accounts at all, so an operator can ship the final env
 * file before the first boot and still create the first account.
 */
export async function isSignupOpen(): Promise<boolean> {
  if (!instanceLimits().signupDisabled) return true;
  if (sawAccount) return false;
  const anyUser = await db.query.users.findFirst({ columns: { id: true } });
  if (!anyUser) return true;
  sawAccount = true;
  return false;
}
