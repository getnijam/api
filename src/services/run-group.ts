import type { Run, TestExecution } from '../db/schema/index.js';
import { testStatus, type TestStatus } from './run-detail.js';

/** A CI run's attempt: one clubbed run (all its shards) plus that run's executions. */
export interface GroupAttempt {
  run: Run;
  executions: TestExecution[];
}

export interface RollupCounts {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** Tests that failed in an earlier attempt and later passed (or flaked). */
  recovered: number;
}

export type GroupStatus = 'passed' | 'failed' | 'flaky' | 'running';

export interface RunGroupRollup {
  status: GroupStatus;
  counts: RollupCounts;
}

/** Oldest attempt first; ci_run_attempt is the order, started_at the tiebreak. */
export function compareAttempts(a: Run, b: Run): number {
  const byAttempt = (a.ciRunAttempt ?? 0) - (b.ciRunAttempt ?? 0);
  if (byAttempt !== 0) return byAttempt;
  return a.startedAt.getTime() - b.startedAt.getTime();
}

function groupByTest(executions: TestExecution[]): Map<string, TestExecution[]> {
  const byTest = new Map<string, TestExecution[]>();
  for (const e of executions) {
    const list = byTest.get(e.testId);
    if (list) list.push(e);
    else byTest.set(e.testId, [e]);
  }
  return byTest;
}

/**
 * Roll up a CI run's attempts (runs sharing one ciRunId) into one outcome.
 *
 * Each distinct test's final status is its status in the *latest* attempt that ran
 * it; a test that failed in an earlier attempt and later passed/flaked is
 * "recovered". The group is failed if any test is still failing, flaky if any test
 * recovered or flaked, else passed; running while any attempt is unfinished and
 * nothing has failed yet. Reuses the same per-test `testStatus` the rest of the UI
 * uses, so clubbed and single views agree.
 */
export function buildRunGroupRollup(attempts: GroupAttempt[]): RunGroupRollup {
  const ordered = [...attempts].sort((a, b) => compareAttempts(a.run, b.run));

  // Per test, the ordered sequence of per-attempt statuses (oldest → newest).
  const perTest = new Map<string, TestStatus[]>();
  for (const { executions } of ordered) {
    for (const [testId, exs] of groupByTest(executions)) {
      const seq = perTest.get(testId) ?? perTest.set(testId, []).get(testId)!;
      seq.push(testStatus(exs));
    }
  }

  const counts: RollupCounts = { total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0, recovered: 0 };
  for (const seq of perTest.values()) {
    const final = seq[seq.length - 1]!;
    const failedEarlier = seq.slice(0, -1).includes('failed');
    counts.total += 1;
    counts[final] += 1;
    if (failedEarlier && (final === 'passed' || final === 'flaky')) counts.recovered += 1;
  }

  const anyRunning = ordered.some((a) => !a.run.finishedAt);
  const status = resolveGroupStatus(counts, anyRunning);
  return { status, counts };
}

function resolveGroupStatus(counts: RollupCounts, anyRunning: boolean): GroupStatus {
  if (counts.failed > 0) return 'failed';
  if (anyRunning) return 'running';
  if (counts.flaky > 0 || counts.recovered > 0) return 'flaky';
  return 'passed';
}
