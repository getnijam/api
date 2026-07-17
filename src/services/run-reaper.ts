import { and, eq, isNull, lt } from 'drizzle-orm';
import { db } from '../db/client.js';
import { runs } from '../db/schema/index.js';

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
export async function reapStaleRuns(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - STALE_AFTER_MS);
  // BYOC (Phase 2): this global sweep covers only the control DB. Once orgs run
  // their own tenant DBs, the reaper must also enumerate active BYO-DB orgs and
  // sweep each tenant DB (there is no single org anchor here). See plans/BYOC_PLAN.md.
  const swept = await db
    .update(runs)
    .set({ status: 'canceled', finishedAt: now, updatedAt: now })
    .where(and(eq(runs.status, 'running'), isNull(runs.finishedAt), lt(runs.updatedAt, cutoff)))
    .returning({ id: runs.id });
  return swept.length;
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
