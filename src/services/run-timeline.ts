import type { Run, TestExecution } from '../db/schema/index.js';
import { testStatus, type TestStatus } from './run-detail.js';

/**
 * One spec file's execution on a single lane (a shard within a browser project):
 * a Gantt bar positioned on the run's wall clock. Timing is derived from the
 * file's individual test-attempt rows (there is no per-file execution record):
 * the bar spans the earliest attempt start to the latest attempt end.
 */
export interface TimelineBar {
  file: string;
  /** Milliseconds from the run's start to this file's first attempt. */
  offsetMs: number;
  /** Wall-clock span of the file's attempts on this lane. */
  durationMs: number;
  /** Rolled-up file status (failed > flaky > passed > skipped). */
  status: TestStatus;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** True when any of the file's tests took more than one attempt. */
  retried: boolean;
  /** Absolute ISO start of the file's first attempt (for the tooltip). */
  startedAt: string;
}

/** One horizontal lane = one CI shard (a "machine") within a browser project. */
export interface TimelineLane {
  shardIndex: number | null;
  bars: TimelineBar[];
}

/** A browser project (Playwright project, e.g. chromium) and its shard lanes. */
export interface TimelineGroup {
  projectName: string | null;
  /** Distinct shard lanes in this group. */
  machineCount: number;
  /** Total spec files in this group. */
  fileCount: number;
  lanes: TimelineLane[];
}

export interface RunTimeline {
  startedAt: string;
  finishedAt: string | null;
  /** Full width of the timeline in ms (the run's wall clock, at least). */
  wallMs: number;
  groups: TimelineGroup[];
}

/** Roll a file's test-status counts up to a single bar status. */
function fileStatus(counts: {
  failed: number;
  flaky: number;
  passed: number;
}): TestStatus {
  if (counts.failed > 0) return 'failed';
  if (counts.flaky > 0) return 'flaky';
  if (counts.passed > 0) return 'passed';
  return 'skipped';
}

/** Group a lane's executions into one bar per spec file. */
function buildLaneBars(execs: TestExecution[], runStart: number): TimelineBar[] {
  const byFile = new Map<string, TestExecution[]>();
  for (const e of execs) {
    const list = byFile.get(e.file);
    if (list) list.push(e);
    else byFile.set(e.file, [e]);
  }

  const bars: TimelineBar[] = [];
  for (const [file, fileExecs] of byFile) {
    const byTest = new Map<string, TestExecution[]>();
    for (const e of fileExecs) {
      const list = byTest.get(e.testId);
      if (list) list.push(e);
      else byTest.set(e.testId, [e]);
    }

    const counts = { total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0 };
    let retried = false;
    for (const attempts of byTest.values()) {
      counts.total += 1;
      counts[testStatus(attempts)] += 1;
      if (attempts.length > 1) retried = true;
    }

    let minStart = Infinity;
    let maxEnd = -Infinity;
    for (const e of fileExecs) {
      const start = e.startedAt.getTime();
      minStart = Math.min(minStart, start);
      maxEnd = Math.max(maxEnd, start + e.durationMs);
    }

    bars.push({
      file,
      offsetMs: Math.max(0, minStart - runStart),
      durationMs: Math.max(0, maxEnd - minStart),
      status: fileStatus(counts),
      total: counts.total,
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      skipped: counts.skipped,
      retried,
      startedAt: new Date(minStart).toISOString(),
    });
  }

  return bars.sort((a, b) => a.offsetMs - b.offsetMs || a.file.localeCompare(b.file));
}

/** Nulls sort last; otherwise numeric ascending. */
function compareNullableNumber(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

/** Nulls sort last; otherwise locale-compare. */
function compareNullableString(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a.localeCompare(b);
}

/**
 * Build a per-file Gantt of a run: browser project -> shard lane -> spec-file bars,
 * positioned on the run's wall clock. Pure; timing is derived from the executions.
 */
export function buildRunTimeline(executions: TestExecution[], run: Run): RunTimeline {
  const runStart = run.startedAt.getTime();

  // project -> shard -> executions
  const byProject = new Map<string | null, Map<number | null, TestExecution[]>>();
  for (const e of executions) {
    const project = e.projectName ?? null;
    const lanes = byProject.get(project) ?? byProject.set(project, new Map()).get(project)!;
    const list = lanes.get(e.shardIndex);
    if (list) list.push(e);
    else lanes.set(e.shardIndex, [e]);
  }

  let maxEndOffset = 0;
  const groups: TimelineGroup[] = [];
  for (const [projectName, laneMap] of byProject) {
    const lanes: TimelineLane[] = [];
    let fileCount = 0;
    for (const [shardIndex, execs] of laneMap) {
      const bars = buildLaneBars(execs, runStart);
      fileCount += bars.length;
      for (const bar of bars) maxEndOffset = Math.max(maxEndOffset, bar.offsetMs + bar.durationMs);
      lanes.push({ shardIndex, bars });
    }
    lanes.sort((a, b) => compareNullableNumber(a.shardIndex, b.shardIndex));
    groups.push({ projectName, machineCount: lanes.length, fileCount, lanes });
  }
  groups.sort((a, b) => compareNullableString(a.projectName, b.projectName));

  const wallClock = run.finishedAt ? run.finishedAt.getTime() - runStart : 0;
  const wallMs = Math.max(wallClock, maxEndOffset, 0);

  return {
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    wallMs,
    groups,
  };
}
