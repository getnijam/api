// Plan limits — the single source of truth for pricing enforcement. Tune here.
// Model + rationale: plans/pricing_payments/PLAN.md.
export type Plan = 'free' | 'pro';

export interface PlanLimits {
  /** Test results per billing month: Free hard-caps here; Pro includes this from 0. */
  testsIncluded: number;
  /** Max org members. */
  seats: number;
  /** Days of run/artifact history retained. */
  retentionDays: number;
}

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: { testsIncluded: 1_000, seats: 2, retentionDays: 7 },
  pro: { testsIncluded: 10_000, seats: Number.POSITIVE_INFINITY, retentionDays: 90 },
};

/** Pro overage: $10 per 10,000 test results beyond the included 10,000. */
export const PRO_OVERAGE = { block: 10_000, cents: 1000 } as const;

/**
 * Max organizations a single user may create (anti-abuse: stops farming the free
 * tier across throwaway orgs). Flat per account, independent of plan. Enforced
 * always (not behind `BILLING_ENFORCED`) since there's no "upgrade for more orgs".
 */
export const MAX_ORGS_PER_USER = 2;

/** Limits for a plan string (defaults to free for anything unexpected). */
export function planLimits(plan: string): PlanLimits {
  return PLAN_LIMITS[plan === 'pro' ? 'pro' : 'free'];
}

/** Pro monthly charge in cents for a test count: $10 × ceil(tests / 10k), min $10. */
export function proChargeCents(tests: number): number {
  return Math.max(1, Math.ceil(tests / PRO_OVERAGE.block)) * PRO_OVERAGE.cents;
}
