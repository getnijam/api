import { and, eq, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import type { Db } from '../db/client.js';
import { getDataDb } from '../db/data-db.js';
import { orgByocConfigs, runs } from '../db/schema/index.js';

// A run that's still 'running' with no execution batch / shard activity for this
// long is treated as abandoned (a crashed reporter, or a sharded run whose
// post-matrix completion step never ran) and auto-marked 'canceled' so it doesn't
// sit on "Running" forever.
const STALE_AFTER_MS = 60 * 60 * 1000; // 1 hour

/**
 * Mark abandoned runs as `canceled`. Atomic + idempotent (the WHERE clause only
 * matches still-running, idle runs), so it's safe to call on a timer from every
 * instance. Returns how many were swept. Never throws to the caller of the timer.
 */
/** Sweep abandoned runs in one database. Atomic + idempotent (WHERE matches only idle runs). */
async function sweepDb(target: Db, cutoff: Date, now: Date): Promise<number> {
  const swept = await target
    .update(runs)
    .set({ status: 'canceled', finishedAt: now, updatedAt: now })
    .where(and(eq(runs.status, 'running'), isNull(runs.finishedAt), lt(runs.updatedAt, cutoff)))
    .returning({ id: runs.id });
  return swept.length;
}

export async function reapStaleRuns(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  // Sweep the control DB (all non-BYO-DB orgs' runs) plus each active BYO-DB org's own
  // tenant DB. There is no single org anchor for this global sweep, so we enumerate the
  // active BYOC configs and route through getDataDb per org. See plans/BYOC_PLAN.md.
  let total = await sweepDb(db, cutoff, now);
  const byocOrgs = await db.query.orgByocConfigs.findMany({
    where: and(eq(orgByocConfigs.dbEnabled, true), eq(orgByocConfigs.dbStatus, 'active')),
    columns: { orgId: true },
  });
  for (const cfg of byocOrgs) {
    try {
      total += await sweepDb(await getDataDb(cfg.orgId), cutoff, now);
    } catch (err) {
      // One unreachable tenant DB must not abort the whole sweep.
      console.error(`[nijam] stale-run reaper: tenant sweep failed for org ${cfg.orgId}:`, err);
    }
  }
  return total;
}

/**
 * Start the in-process reaper sweep. A lightweight `setInterval` (no queue/worker),
 * `unref()`'d so it never keeps the process alive on shutdown. No-op'd in tests.
 */
export function startStaleRunReaper(intervalMs = 15 * 60 * 1000): void {
  const timer = setInterval(() => {
    reapStaleRuns()
      .then((n) => {
        if (n > 0) console.log(`[nijam] reaped ${n} stale run(s) → canceled`);
      })
      .catch((err) => console.error('[nijam] stale-run reaper failed:', err));
  }, intervalMs);
  timer.unref();
}
