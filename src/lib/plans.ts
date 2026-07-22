// Plan limits, the single source of truth for pricing enforcement. Tune here.
// Model + rationale: plans/pricing_payments/PLAN.md.
// There is one paid plan (Pro: $20/mo base + metered overage). Bring Your Own Cloud is a
// CAPABILITY of Pro, not a separate plan: when a Pro org enables BYOC (its own DB/storage),
// metering is waived so it pays the flat base (see services/byoc.ts isByocActive).
export type Plan = 'free' | 'pro';

export interface PlanLimits {
  /**
   * Credits per billing month: Free hard-caps here; Pro includes this from 0.
   * 1 credit = 1 Playwright test = 100 pytest/Vitest tests (see lib/credits.ts).
   */
  creditsIncluded: number;
  /** Max org members. */
  seats: number;
  /** Days of run/artifact history retained. */
  retentionDays: number;
}

export const PLAN_LIMITS: Record<Plan, PlanLimits> = {
  free: { creditsIncluded: 1_000, seats: 3, retentionDays: 7 },
  pro: { creditsIncluded: 10_000, seats: Number.POSITIVE_INFINITY, retentionDays: 90 },
};

/** Pro base subscription: $20/mo (fixed price), in cents. Also the flat price a BYOC org pays. */
export const PRO_BASE_CENTS = 2000;

/**
 * Pro overage: early-bird $10 per 10,000 credits beyond the included 10,000
 * ($0.001/credit, linear), half the standard $0.002 metered rate. Base ($20) unchanged.
 */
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

/**
 * Estimated Pro charge for the period in cents: the $20 base plus **linear**
 * overage on credits beyond the included 10,000 ($0.001/credit, early-bird rate).
 * Matches Polar's per-unit metered price (Polar has no stepped/package pricing).
 * e.g. 10k → $20, 15k → $25, 35k → $45 credits.
 */
export function proChargeCents(credits: number): number {
  const overageUnits = Math.max(0, credits - PLAN_LIMITS.pro.creditsIncluded);
  const overageCents = Math.round((overageUnits * PRO_OVERAGE.cents) / PRO_OVERAGE.block);
  return PRO_BASE_CENTS + overageCents;
}
