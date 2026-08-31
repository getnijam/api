import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { quarantinedTests, runs, testExecutions } from '../db/schema/index.js';
import type { TestExecution } from '../db/schema/index.js';
import { testStatus } from './run-detail.js';
import type { TestStatus } from './run-detail.js';

/** A quarantined test that failed in a run, as the message builders need to name it. */
export interface QuarantinedFailure {
  testId: string;
  title: string;
  file: string;
}

export interface QuarantineOutcome {
  /** How many of the run's failed tests were quarantined. */
  count: number;
  /** Those tests, for the check output / PR comment / Slack line. */
  tests: QuarantinedFailure[];
}

export const NO_QUARANTINE: QuarantineOutcome = { count: 0, tests: [] };

/** The project's quarantined test ids. One query, on the org's data DB. */
export async function listQuarantinedTestIds(dataDb: Db, projectId: string): Promise<Set<string>> {
  const rows = await dataDb
    .select({ testId: quarantinedTests.testId })
    .from(quarantinedTests)
    .where(eq(quarantinedTests.projectId, projectId));
  return new Set(rows.map((r) => r.testId));
}

/**
 * Which of a run's FAILED tests are quarantined, resolved once at finalize.
 *
 * Failure is decided by `testStatus` (the same rule the UI and the run summary use), so a
 * test that failed then passed on retry is flaky, not failed, and never counts here. The
 * result is snapshotted onto the run, never recomputed later, so removing a test from
 * quarantine cannot rewrite what a past run reported. See plans/QUARANTINE_PLAN.md.
 */
export async function resolveQuarantinedFailures(
  dataDb: Db,
  projectId: string,
  executions: TestExecution[],
): Promise<QuarantineOutcome> {
  if (executions.length === 0) return NO_QUARANTINE;

  const quarantined = await listQuarantinedTestIds(dataDb, projectId);
  if (quarantined.size === 0) return NO_QUARANTINE;

  // Group attempts per test, exactly as buildRunDetail does, so the two agree.
  const byTest = new Map<string, TestExecution[]>();
  for (const e of executions) {
    if (!quarantined.has(e.testId)) continue; // only the quarantined ones matter here
    const list = byTest.get(e.testId);
    if (list) list.push(e);
    else byTest.set(e.testId, [e]);
  }

  const tests: QuarantinedFailure[] = [];
  for (const attempts of byTest.values()) {
    if (testStatus(attempts) !== 'failed') continue;
    const final = attempts[0]!;
    tests.push({ testId: final.testId, title: final.title, file: final.file });
  }

  return { count: tests.length, tests };
}

/**
 * Re-read the quarantined tests of an ALREADY finalized run, for surfaces that render a
 * stored run (the run page, a re-sent notification). Uses the run's snapshot count as the
 * authority and only looks up the rows for display, so a quarantine removed since the run
 * finalized cannot change the verdict, only the labels beside it.
 */
export async function quarantinedFailuresForRun(
  dataDb: Db,
  projectId: string,
  executions: TestExecution[],
  snapshotCount: number,
): Promise<QuarantineOutcome> {
  if (snapshotCount === 0) return NO_QUARANTINE;
  const resolved = await resolveQuarantinedFailures(dataDb, projectId, executions);
  return { count: snapshotCount, tests: resolved.tests };
}

/**
 * Tag a list of tests with their quarantine state. Applied at the route's serialization
 * step rather than threaded through buildProjectTests/buildFlakyTests/buildFailingTests,
 * so the three aggregation functions stay pure and unaware of quarantine.
 */
export function withQuarantine<T extends { testId: string }>(
  tests: T[],
  quarantined: ReadonlySet<string>,
): (T & { quarantined: boolean })[] {
  return tests.map((t) => ({ ...t, quarantined: quarantined.has(t.testId) }));
}

/** Quarantine entries for a project, newest first, with who and when. */
export async function listQuarantine(dataDb: Db, projectId: string) {
  return dataDb.query.quarantinedTests.findMany({
    where: eq(quarantinedTests.projectId, projectId),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
}

/** How many runs back the quarantine view looks when summarising a test's behaviour. */
const HISTORY_RUNS = 20;

/** One run's outcome for a quarantined test, newest first. */
export interface QuarantineHistoryEntry {
  runId: string;
  status: TestStatus;
  startedAt: string;
}

export interface QuarantineHistory {
  entries: QuarantineHistoryEntry[];
  /**
   * Consecutive passes counting back from the most recent run that ran this test.
   * This is the un-quarantine signal: a test that has passed for weeks is a candidate
   * for coming out, which is the difference between a ledger and a `test.skip()`
   * graveyard. Flaky does NOT count as a pass, it is exactly what got it parked.
   */
  consecutivePasses: number;
}

/**
 * Recent per-run outcomes for each quarantined test, in one bounded pair of queries
 * rather than one per entry. Scans the last HISTORY_RUNS finalized runs only, so the
 * cost does not grow with the project's history or the size of the quarantine list.
 */
export async function quarantineHistories(
  dataDb: Db,
  projectId: string,
  testIds: string[],
): Promise<Map<string, QuarantineHistory>> {
  const out = new Map<string, QuarantineHistory>();
  if (testIds.length === 0) return out;

  const recentRuns = await dataDb.query.runs.findMany({
    where: and(eq(runs.projectId, projectId), isNotNull(runs.finishedAt)),
    orderBy: [desc(runs.startedAt)],
    limit: HISTORY_RUNS,
    columns: { id: true, startedAt: true },
  });
  if (recentRuns.length === 0) return out;

  const execs = await dataDb.query.testExecutions.findMany({
    where: and(
      inArray(testExecutions.runId, recentRuns.map((r) => r.id)),
      inArray(testExecutions.testId, testIds),
    ),
  });

  // (testId, runId) -> attempts, so each run yields one status via the shared rule.
  const byTestRun = new Map<string, TestExecution[]>();
  for (const e of execs) {
    const key = `${e.testId}\u0000${e.runId}`;
    const list = byTestRun.get(key);
    if (list) list.push(e);
    else byTestRun.set(key, [e]);
  }

  for (const testId of testIds) {
    const entries: QuarantineHistoryEntry[] = [];
    for (const run of recentRuns) {
      const attempts = byTestRun.get(`${testId}\u0000${run.id}`);
      if (!attempts) continue; // the test did not run in this run
      entries.push({
        runId: run.id,
        status: testStatus(attempts),
        startedAt: run.startedAt.toISOString(),
      });
    }
    let consecutivePasses = 0;
    for (const e of entries) {
      if (e.status !== 'passed') break;
      consecutivePasses += 1;
    }
    out.set(testId, { entries, consecutivePasses });
  }
  return out;
}

/** Quarantine entries matching any of `testIds` (for badging a list of tests). */
export async function listQuarantineFor(dataDb: Db, projectId: string, testIds: string[]) {
  if (testIds.length === 0) return [];
  return dataDb
    .select()
    .from(quarantinedTests)
    .where(and(eq(quarantinedTests.projectId, projectId), inArray(quarantinedTests.testId, testIds)));
}
