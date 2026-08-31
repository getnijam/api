import type { Run, TestExecution } from '../db/schema/index.js';

export type TestStatus = 'passed' | 'failed' | 'flaky' | 'skipped';

export interface FileSummary {
  file: string;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** How many of this file's `failed` tests are quarantined. A subset of `failed`. */
  quarantined: number;
  // A planned spec file with no executions yet (reported up front, not run).
  pending: boolean;
}

export interface RunAggregate {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** How many of `failed` are quarantined. A subset of `failed`, not a sibling. */
  quarantined: number;
  durationSec: number | null;
}

export interface RunDetail {
  summary: RunAggregate;
  files: FileSummary[];
}

const PASSING = 'passed';
const SKIPPED = 'skipped';

/**
 * Resolve a single test's status from its attempts (Playwright semantics):
 * take the final attempt (highest retry); flaky = final passed but an earlier
 * attempt didn't. Skipped only when every attempt is skipped.
 */
export function testStatus(attempts: TestExecution[]): TestStatus {
  const ordered = [...attempts].sort((a, b) => a.retry - b.retry);
  const final = ordered[ordered.length - 1]!;
  if (final.status === SKIPPED) return SKIPPED;
  if (final.status === PASSING) {
    const retriedAfterFailure = ordered.slice(0, -1).some((a) => a.status !== PASSING);
    return retriedAfterFailure ? 'flaky' : 'passed';
  }
  return 'failed'; // failed | timedOut | interrupted
}

function emptyFile(file: string, pending = false): FileSummary {
  return { file, total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0, quarantined: 0, pending };
}

/**
 * Group a run's executions into per-spec-file test counts + an overall summary.
 * Pure: counts come from the executions; durationSec is the run's wall clock.
 */
export function buildRunDetail(
  executions: TestExecution[],
  run: Run,
  // The project's quarantined test ids. A quarantined test that FAILED is counted in
  // `quarantined` as well as `failed`, never instead of it: the test really did fail,
  // what changes is whether it blocks. Omitted = nothing is quarantined.
  quarantined: ReadonlySet<string> = new Set(),
): RunDetail {
  // Group attempts by stable test id.
  const byTest = new Map<string, TestExecution[]>();
  for (const e of executions) {
    const list = byTest.get(e.testId);
    if (list) list.push(e);
    else byTest.set(e.testId, [e]);
  }

  const files = new Map<string, FileSummary>();
  const summary: RunAggregate = {
    total: 0,
    passed: 0,
    failed: 0,
    flaky: 0,
    skipped: 0,
    quarantined: 0,
    durationSec: null,
  };

  for (const [testId, attempts] of byTest) {
    const status = testStatus(attempts);
    const file = attempts[0]!.file;
    const f = files.get(file) ?? files.set(file, emptyFile(file)).get(file)!;
    f.total += 1;
    f[status] += 1;
    summary.total += 1;
    summary[status] += 1;
    // Counted alongside `failed`, not instead of it. Only a FAILED test can be a
    // quarantined failure; a quarantined test that passed is just a pass.
    if (status === 'failed' && quarantined.has(testId)) {
      f.quarantined += 1;
      summary.quarantined += 1;
    }
  }

  // Show the whole suite immediately: every planned spec file that hasn't produced
  // an execution yet becomes a pending row, and the total reflects the planned count
  // (reported up front) so it doesn't creep up as tests finish.
  for (const file of run.plannedFiles ?? []) {
    if (!files.has(file)) files.set(file, emptyFile(file, true));
  }
  if (run.plannedTotal != null) summary.total = Math.max(run.plannedTotal, summary.total);

  summary.durationSec = run.finishedAt
    ? Math.max(0, Math.round((run.finishedAt.getTime() - run.startedAt.getTime()) / 1000))
    : null;

  return {
    summary,
    files: [...files.values()].sort((a, b) => a.file.localeCompare(b.file)),
  };
}
