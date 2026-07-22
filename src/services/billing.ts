import { and, count, eq, gt, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  orgs,
  orgMembers,
  orgInvitations,
  orgUsagePeriods,
} from '../db/schema/index.js';
import type { OrgUsagePeriod } from '../db/schema/index.js';
import { planLimits } from '../lib/plans.js';
import { CENTICREDITS_PER_CREDIT, toCredits } from '../lib/credits.js';

/**
 * Whether plan caps actually *block* (the 402s). Off by default so this code is
 * safe to ship to prod before the upgrade path (Phase B) exists, usage is still
 * counted, but nothing is rejected. Flip `BILLING_ENFORCED=true` once users can
 * upgrade. Read at call time to avoid env import-order surprises.
 */
export function billingEnforced(): boolean {
  return process.env.BILLING_ENFORCED === 'true';
}

/**
 * The anniversary-based usage window containing `now`, anchored on `anchor`'s
 * day-of-month (the org's creation day). Boundaries are midnight UTC on the
 * anniversary day, an org created Jan 15 resets on the 15th of each month, not
 * the 1st. Short months clamp to their last day (Jan 31 → Feb 28 → Mar 31, then
 * back to the 31st), the standard billing-cycle behaviour.
 */
export function billingPeriod(
  anchor: Date,
  now = new Date(),
): { start: Date; end: Date } {
  const aYear = anchor.getUTCFullYear();
  const aMonth = anchor.getUTCMonth();
  const aDay = anchor.getUTCDate();

  // The k-th anniversary boundary (midnight UTC), clamping the day to the target
  // month's length while always referencing the original anchor day.
  const anniversary = (k: number): Date => {
    const total = aMonth + k;
    const year = aYear + Math.floor(total / 12);
    const month = ((total % 12) + 12) % 12;
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month, Math.min(aDay, daysInMonth)));
  };

  // Estimate the cycle index from the month delta, then correct for day/length
  // clamping (the true boundary can sit ±1 month off the estimate).
  let k = (now.getUTCFullYear() - aYear) * 12 + (now.getUTCMonth() - aMonth);
  while (anniversary(k) > now) k--;
  while (anniversary(k + 1) <= now) k++;
  return { start: anniversary(k), end: anniversary(k + 1) };
}

interface WindowOrg {
  plan: string;
  createdAt: Date;
  billingCycleStart: Date | null;
  billingCycleEnd: Date | null;
}

/**
 * The usage window for an org. Pro orgs follow their Polar subscription billing
 * period (mirrored onto the org from the subscription webhook) so usage + reset
 * track the invoice; everyone else uses the creation-anniversary cycle. One
 * helper for both `getUsagePeriod` and `checkTestCap` so they never diverge.
 */
function currentWindow(org: WindowOrg | undefined): { start: Date; end: Date } {
  if (org?.plan === 'pro' && org.billingCycleStart && org.billingCycleEnd) {
    return { start: org.billingCycleStart, end: org.billingCycleEnd };
  }
  return billingPeriod(org?.createdAt ?? new Date());
}

const WINDOW_COLUMNS = {
  plan: true,
  createdAt: true,
  billingCycleStart: true,
  billingCycleEnd: true,
} as const;

/** Get-or-create the current usage-period row for an org. */
export async function getUsagePeriod(orgId: string): Promise<OrgUsagePeriod> {
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, orgId),
    columns: WINDOW_COLUMNS,
  });
  const { start, end } = currentWindow(org);
  const inserted = await db
    .insert(orgUsagePeriods)
    .values({ orgId, periodStart: start, periodEnd: end })
    .onConflictDoNothing({
      target: [orgUsagePeriods.orgId, orgUsagePeriods.periodStart],
    })
    .returning();
  if (inserted[0]) return inserted[0];
  const existing = await db.query.orgUsagePeriods.findFirst({
    where: and(
      eq(orgUsagePeriods.orgId, orgId),
      eq(orgUsagePeriods.periodStart, start),
    ),
  });
  return existing!;
}

export interface TestCap {
  plan: string;
  /** Credits used this period (centicredits ÷ 100; may be fractional for pytest/Vitest). */
  used: number;
  /** Plan's included credits. */
  limit: number;
  /** Raw test count this period (informational; not the billable unit). */
  tests: number;
  /** A Free org that's at/over its monthly credit limit, ingestion should pause. */
  over: boolean;
  /** When the current usage window rolls over (the next anniversary boundary). */
  resetsAt: Date;
}

/** This period's credit usage + whether a Free org has hit its cap. */
export async function checkTestCap(orgId: string): Promise<TestCap> {
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, orgId),
    columns: WINDOW_COLUMNS,
  });
  const plan = org?.plan ?? 'free';
  const period = await getUsagePeriod(orgId);
  const limit = planLimits(plan).creditsIncluded;
  // Cap math runs in centicredits (integer-exact); compare against the limit scaled up.
  const limitUnits = limit * CENTICREDITS_PER_CREDIT;
  // Same window as getUsagePeriod (Pro → Polar billing period, else anniversary).
  // `over` is Free-only: Pro is intentionally uncapped (overage flows to Polar).
  const { end } = currentWindow(org);
  return {
    plan,
    used: toCredits(period.creditUnits),
    limit,
    tests: period.testResults,
    over: plan === 'free' && period.creditUnits >= limitUnits,
    resetsAt: end,
  };
}

/**
 * Atomically add a batch's usage to the org's current period (creating it if needed):
 * the raw test count (`tests`) and the billable `creditUnits` (centicredits).
 */
export async function recordUsage(
  orgId: string,
  usage: { tests: number; creditUnits: number },
): Promise<void> {
  if (usage.tests <= 0 && usage.creditUnits <= 0) return;
  const period = await getUsagePeriod(orgId); // get-or-create the current cycle's row
  await db
    .update(orgUsagePeriods)
    .set({
      testResults: sql`${orgUsagePeriods.testResults} + ${usage.tests}`,
      creditUnits: sql`${orgUsagePeriods.creditUnits} + ${usage.creditUnits}`,
      updatedAt: new Date(),
    })
    .where(eq(orgUsagePeriods.id, period.id));
}

export interface SeatUsage {
  plan: string;
  members: number;
  pending: number;
  /** Plan seat limit (Infinity for Pro). */
  limit: number;
}

/** Member + pending-invite counts vs the plan's seat limit. */
export async function seatUsage(orgId: string): Promise<SeatUsage> {
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, orgId),
    columns: { plan: true },
  });
  const plan = org?.plan ?? 'free';
  const [m] = await db
    .select({ n: count() })
    .from(orgMembers)
    .where(eq(orgMembers.orgId, orgId));
  const [p] = await db
    .select({ n: count() })
    .from(orgInvitations)
    .where(
      and(
        eq(orgInvitations.orgId, orgId),
        isNull(orgInvitations.acceptedAt),
        isNull(orgInvitations.rejectedAt),
        gt(orgInvitations.expiresAt, new Date()),
      ),
    );
  return {
    plan,
    members: Number(m?.n ?? 0),
    pending: Number(p?.n ?? 0),
    limit: planLimits(plan).seats,
  };
}

export interface OrgBillingFields {
  plan?: string;
  billingStatus?: string | null;
  polarCustomerId?: string | null;
  polarSubscriptionId?: string | null;
  billingCycleStart?: Date | null;
  billingCycleEnd?: Date | null;
}

/**
 * Apply Polar subscription state to an org, the webhook's write path. Only the
 * provided fields change. Idempotent: webhooks set absolute state, not deltas.
 */
export async function updateOrgBilling(
  orgId: string,
  fields: OrgBillingFields,
): Promise<void> {
  await db
    .update(orgs)
    .set({ ...fields, updatedAt: new Date() })
    .where(eq(orgs.id, orgId));
}

/**
 * Insert a `+nijam-<org>` sub-address before the `@` so a user who owns several orgs gets
 * a DISTINCT Polar customer email per org (Polar requires one customer per email within
 * its organization). Sub-addressing is RFC 5233, mail still reaches the same inbox on
 * providers that support it (Gmail and most). Idempotent (never double-tags) and a no-op
 * for anything that is not a plain `local@domain`.
 */
export function subAddressEmail(email: string, orgId: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return email; // not a normal address, leave it for Polar to validate
  const tag = `+nijam-${orgId.replace(/-/g, '').slice(0, 12)}`;
  const local = email.slice(0, at);
  if (local.endsWith(tag)) return email; // already tagged for this org
  return `${local}${tag}@${email.slice(at + 1)}`;
}

/**
 * The email to send as an org's Polar customer contact at checkout. Prefers the org's
 * configured `billingEmail` (falling back to the acting user's email), then sub-addresses
 * it ONLY if another org already holds a live Polar customer on that exact address
 * (case-insensitive), so single-org users keep their clean email and only a real clash is
 * worked around. The narrow race where a sibling org's customer id is not yet mirrored
 * back is caught separately by the checkout route's duplicate-email retry.
 */
export async function resolveBillingEmail(
  orgId: string,
  configured: string | null,
  fallback: string,
): Promise<string> {
  const base = configured?.trim() || fallback;
  const clash = await db.query.orgs.findFirst({
    columns: { id: true },
    where: and(
      ne(orgs.id, orgId),
      isNotNull(orgs.polarCustomerId),
      eq(sql`lower(${orgs.billingEmail})`, base.toLowerCase()),
    ),
  });
  return clash ? subAddressEmail(base, orgId) : base;
}
