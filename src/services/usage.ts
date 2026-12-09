import { and, count, eq, gt, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs, orgMembers, orgInvitations, orgUsagePeriods } from '../db/schema/index.js';
import type { OrgUsagePeriod } from '../db/schema/index.js';
import { maxTestsPerMonth } from '../lib/limits.js';

/**
 * The monthly usage window containing `now`, anchored on `anchor`'s day-of-month (the
 * org's creation day). Boundaries are midnight UTC on the anniversary day: an org
 * created Jan 15 resets on the 15th of each month, not the 1st. Short months clamp to
 * their last day (Jan 31 → Feb 28 → Mar 31, then back to the 31st).
 */
export function usagePeriod(anchor: Date, now = new Date()): { start: Date; end: Date } {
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

/** Get-or-create the current usage-period row for an org. */
export async function getUsagePeriod(orgId: string): Promise<OrgUsagePeriod> {
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, orgId),
    columns: { createdAt: true },
  });
  const { start, end } = usagePeriod(org?.createdAt ?? new Date());
  const inserted = await db
    .insert(orgUsagePeriods)
    .values({ orgId, periodStart: start, periodEnd: end })
    .onConflictDoNothing({
      target: [orgUsagePeriods.orgId, orgUsagePeriods.periodStart],
    })
    .returning();
  if (inserted[0]) return inserted[0];
  const existing = await db.query.orgUsagePeriods.findFirst({
    where: and(eq(orgUsagePeriods.orgId, orgId), eq(orgUsagePeriods.periodStart, start)),
  });
  return existing!;
}

export interface TestLimit {
  /** Test results stored this cycle (retries and shards count). */
  tests: number;
  /** `MAX_TESTS_PER_MONTH`, or null when the instance has no limit. */
  limit: number | null;
  /** The org is at or over the limit, so the next batch is refused. Never true without a limit. */
  over: boolean;
  periodStart: Date;
  /** When the current cycle rolls over. */
  resetsAt: Date;
}

/** This cycle's test count against the instance limit. */
export async function checkTestLimit(orgId: string): Promise<TestLimit> {
  const period = await getUsagePeriod(orgId);
  const limit = maxTestsPerMonth();
  return {
    tests: period.testResults,
    limit,
    over: limit !== null && period.testResults >= limit,
    periodStart: period.periodStart,
    resetsAt: period.periodEnd,
  };
}

/** Atomically add newly stored test results to the org's current cycle (creating it if needed). */
export async function recordUsage(orgId: string, tests: number): Promise<void> {
  if (tests <= 0) return;
  const period = await getUsagePeriod(orgId); // get-or-create the current cycle's row
  await db
    .update(orgUsagePeriods)
    .set({
      testResults: sql`${orgUsagePeriods.testResults} + ${tests}`,
      updatedAt: new Date(),
    })
    .where(eq(orgUsagePeriods.id, period.id));
}

/** Member and live pending-invitation counts for an org. Neither is limited. */
export async function memberCounts(
  orgId: string,
): Promise<{ members: number; pendingInvites: number }> {
  const [m] = await db.select({ n: count() }).from(orgMembers).where(eq(orgMembers.orgId, orgId));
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
  return { members: Number(m?.n ?? 0), pendingInvites: Number(p?.n ?? 0) };
}
