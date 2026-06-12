import type { TestExecution } from '../db/schema/index.js';
import { testStatus, type TestStatus } from './run-detail.js';

export interface ProjectTest {
  testId: string;
  title: string;
  titlePath: string[];
  file: string;
  status: TestStatus;
  durationMs: number;
  /** Retry index of the final attempt = number of retries (0 = ran once). */
  retries: number;
  line: number | null;
  lastRunAt: string;
}

const SEVERITY: Record<TestStatus, number> = { failed: 0, flaky: 1, skipped: 2, passed: 3 };

/**
 * Aggregate distinct test cases from a project's recent runs. For each `test_id`,
 * take the most-recent run that ran it and derive its status from that run's
 * attempts (so flaky is detected the same way the run/file views do).
 *
 * `runs` are the recent finalized runs (id + startedAt); `execs` are their
 * executions. Returns failing → flaky → skipped → passed, then by file/title.
 */
export function buildProjectTests(
  runs: { id: string; startedAt: Date }[],
  execs: TestExecution[],
): ProjectTest[] {
  const runStartedAt = new Map(runs.map((r) => [r.id, r.startedAt.getTime()]));

  // testId → runId → attempts
  const byTest = new Map<string, Map<string, TestExecution[]>>();
  for (const e of execs) {
    let runsForTest = byTest.get(e.testId);
    if (!runsForTest) byTest.set(e.testId, (runsForTest = new Map()));
    const attempts = runsForTest.get(e.runId);
    if (attempts) attempts.push(e);
    else runsForTest.set(e.runId, [e]);
  }

  const out: ProjectTest[] = [];
  for (const runsForTest of byTest.values()) {
    // The most recent run that included this test.
    let latestRunId = '';
    let latestTs = -1;
    for (const runId of runsForTest.keys()) {
      const ts = runStartedAt.get(runId) ?? -1;
      if (ts > latestTs) {
        latestTs = ts;
        latestRunId = runId;
      }
    }
    const attempts = runsForTest.get(latestRunId)!.slice().sort((a, b) => a.retry - b.retry);
    const first = attempts[0]!;
    const final = attempts[attempts.length - 1]!;
    out.push({
      testId: first.testId,
      title: first.title,
      titlePath: first.titlePath,
      file: first.file,
      status: testStatus(attempts),
      durationMs: final.durationMs,
      retries: final.retry,
      line: final.line,
      lastRunAt: new Date(latestTs).toISOString(),
    });
  }

  out.sort(
    (a, b) =>
      SEVERITY[a.status] - SEVERITY[b.status] ||
      a.file.localeCompare(b.file) ||
      a.title.localeCompare(b.title),
  );
  return out;
}

// ---- Flaky tests (Phase 10) ----

export interface FlakyTest extends ProjectTest {
  /** Number of runs in the window where this test was flaky. */
  flakeCount: number;
  /** ISO time of the most recent flaky run — drives the sort. */
  lastFlakeAt: string;
}

/**
 * Flaky tests across a project's recent runs: any test that was flaky (final
 * attempt passed after an earlier failure) in at least one of the `runs` window.
 * `flakeCount` is how many of those runs it flaked in; the summary reflects the
 * most recent run that ran it, status forced to `flaky`. Sorted most-recent
 * flake first, then by flake count, then title.
 */
export function buildFlakyTests(
  runs: { id: string; startedAt: Date }[],
  execs: TestExecution[],
): FlakyTest[] {
  const runStartedAt = new Map(runs.map((r) => [r.id, r.startedAt.getTime()]));

  // testId → runId → attempts
  const byTest = new Map<string, Map<string, TestExecution[]>>();
  for (const e of execs) {
    let runsForTest = byTest.get(e.testId);
    if (!runsForTest) byTest.set(e.testId, (runsForTest = new Map()));
    const attempts = runsForTest.get(e.runId);
    if (attempts) attempts.push(e);
    else runsForTest.set(e.runId, [e]);
  }

  const out: FlakyTest[] = [];
  for (const runsForTest of byTest.values()) {
    let flakeCount = 0;
    let lastFlakeTs = -1;
    let latestRunId = '';
    let latestTs = -1;
    for (const [runId, group] of runsForTest) {
      const ts = runStartedAt.get(runId) ?? -1;
      if (ts > latestTs) {
        latestTs = ts;
        latestRunId = runId;
      }
      const attempts = group.slice().sort((a, b) => a.retry - b.retry);
      if (testStatus(attempts) === 'flaky') {
        flakeCount++;
        if (ts > lastFlakeTs) lastFlakeTs = ts;
      }
    }
    if (flakeCount === 0) continue;

    const attempts = runsForTest.get(latestRunId)!.slice().sort((a, b) => a.retry - b.retry);
    const first = attempts[0]!;
    const final = attempts[attempts.length - 1]!;
    out.push({
      testId: first.testId,
      title: first.title,
      titlePath: first.titlePath,
      file: first.file,
      status: 'flaky',
      durationMs: final.durationMs,
      retries: final.retry,
      line: final.line,
      lastRunAt: new Date(latestTs).toISOString(),
      flakeCount,
      lastFlakeAt: new Date(lastFlakeTs).toISOString(),
    });
  }

  out.sort(
    (a, b) =>
      b.lastFlakeAt.localeCompare(a.lastFlakeAt) ||
      b.flakeCount - a.flakeCount ||
      a.title.localeCompare(b.title),
  );
  return out;
}

// ---- Failing tests ----

export interface FailingTest extends ProjectTest {
  /** Number of runs in the window where this test failed. */
  failCount: number;
  /** ISO time of the most recent failing run — drives the sort. */
  lastFailAt: string;
}

/**
 * Failing tests across a project's recent runs: any test that failed (its final
 * attempt failed) in at least one of the `runs` window. `failCount` is how many
 * of those runs it failed in; the summary reflects the most recent run that ran
 * it, status forced to `failed`. Sorted most-recent failure first, then by fail
 * count, then title — so the tests failing in the latest runs surface at the top.
 */
export function buildFailingTests(
  runs: { id: string; startedAt: Date }[],
  execs: TestExecution[],
): FailingTest[] {
  const runStartedAt = new Map(runs.map((r) => [r.id, r.startedAt.getTime()]));

  // testId → runId → attempts
  const byTest = new Map<string, Map<string, TestExecution[]>>();
  for (const e of execs) {
    let runsForTest = byTest.get(e.testId);
    if (!runsForTest) byTest.set(e.testId, (runsForTest = new Map()));
    const attempts = runsForTest.get(e.runId);
    if (attempts) attempts.push(e);
    else runsForTest.set(e.runId, [e]);
  }

  const out: FailingTest[] = [];
  for (const runsForTest of byTest.values()) {
    let failCount = 0;
    let lastFailTs = -1;
    let latestRunId = '';
    let latestTs = -1;
    for (const [runId, group] of runsForTest) {
      const ts = runStartedAt.get(runId) ?? -1;
      if (ts > latestTs) {
        latestTs = ts;
        latestRunId = runId;
      }
      const attempts = group.slice().sort((a, b) => a.retry - b.retry);
      if (testStatus(attempts) === 'failed') {
        failCount++;
        if (ts > lastFailTs) lastFailTs = ts;
      }
    }
    if (failCount === 0) continue;

    const attempts = runsForTest.get(latestRunId)!.slice().sort((a, b) => a.retry - b.retry);
    const first = attempts[0]!;
    const final = attempts[attempts.length - 1]!;
    out.push({
      testId: first.testId,
      title: first.title,
      titlePath: first.titlePath,
      file: first.file,
      status: 'failed',
      durationMs: final.durationMs,
      retries: final.retry,
      line: final.line,
      lastRunAt: new Date(latestTs).toISOString(),
      failCount,
      lastFailAt: new Date(lastFailTs).toISOString(),
    });
  }

  out.sort(
    (a, b) =>
      b.lastFailAt.localeCompare(a.lastFailAt) ||
      b.failCount - a.failCount ||
      a.title.localeCompare(b.title),
  );
  return out;
}

// ---- Test detail (Phase 9b) ----

export interface RunGitRow {
  id: string;
  startedAt: Date;
  commitSha: string | null;
  branch: string | null;
  repository: string | null;
  ciProvider: string | null;
  ciRunUrl: string | null;
}

export interface TestHistoryEntry {
  runId: string;
  status: TestStatus;
  commitSha: string | null;
  branch: string | null;
  durationMs: number;
  startedAt: string;
}

export interface TestDetail {
  test: ProjectTest;
  history: TestHistoryEntry[];
  latestRun: Omit<RunGitRow, 'startedAt'>;
  /** The test's line per run id — lets the route pin the source line to a version. */
  lineByRun: Map<string, number | null>;
}

/**
 * Build a single test's detail from `runs` (recent finalized, with git context)
 * and the test's `execs`. Per run: status via `testStatus`, final-attempt
 * duration. `test` reflects the most recent run. Returns null if the test has no
 * executions in the window.
 */
export function buildTestDetail(runs: RunGitRow[], execs: TestExecution[]): TestDetail | null {
  if (execs.length === 0) return null;
  const runById = new Map(runs.map((r) => [r.id, r]));

  // runId → attempts (all for this one test)
  const byRun = new Map<string, TestExecution[]>();
  for (const e of execs) {
    const list = byRun.get(e.runId);
    if (list) list.push(e);
    else byRun.set(e.runId, [e]);
  }

  const history: TestHistoryEntry[] = [];
  const lineByRun = new Map<string, number | null>();
  for (const [runId, group] of byRun) {
    const run = runById.get(runId);
    if (!run) continue;
    const attempts = group.slice().sort((a, b) => a.retry - b.retry);
    const final = attempts[attempts.length - 1]!;
    lineByRun.set(runId, final.line);
    history.push({
      runId,
      status: testStatus(attempts),
      commitSha: run.commitSha,
      branch: run.branch,
      durationMs: final.durationMs,
      startedAt: run.startedAt.toISOString(),
    });
  }
  history.sort((a, b) => a.startedAt.localeCompare(b.startedAt)); // chronological

  const latest = history[history.length - 1]!;
  const latestAttempts = byRun.get(latest.runId)!.slice().sort((a, b) => a.retry - b.retry);
  const first = latestAttempts[0]!;
  const finalLatest = latestAttempts[latestAttempts.length - 1]!;
  const latestRun = runById.get(latest.runId)!;

  return {
    test: {
      testId: first.testId,
      title: first.title,
      titlePath: first.titlePath,
      file: first.file,
      status: testStatus(latestAttempts),
      durationMs: finalLatest.durationMs,
      retries: finalLatest.retry,
      line: finalLatest.line,
      lastRunAt: latest.startedAt,
    },
    history,
    latestRun: {
      id: latestRun.id,
      commitSha: latestRun.commitSha,
      branch: latestRun.branch,
      repository: latestRun.repository,
      ciProvider: latestRun.ciProvider,
      ciRunUrl: latestRun.ciRunUrl,
    },
    lineByRun,
  };
}
