import { and, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { quarantinedTests } from '../db/schema/index.js';
import type { TestExecution } from '../db/schema/index.js';
import { testStatus } from './run-detail.js';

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

/** Quarantine entries for a project, newest first, with who and when. */
export async function listQuarantine(dataDb: Db, projectId: string) {
  return dataDb.query.quarantinedTests.findMany({
    where: eq(quarantinedTests.projectId, projectId),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
}

/** Quarantine entries matching any of `testIds` (for badging a list of tests). */
export async function listQuarantineFor(dataDb: Db, projectId: string, testIds: string[]) {
  if (testIds.length === 0) return [];
  return dataDb
    .select()
    .from(quarantinedTests)
    .where(and(eq(quarantinedTests.projectId, projectId), inArray(quarantinedTests.testId, testIds)));
}
