import { z } from '@hono/zod-openapi';
import type { Project, QuarantinedTest, Run } from '../../db/schema/index.js';

/** Card-glyph keys. Stored as short keys; the frontend owns the visual mapping. The
 *  last three are per-framework glyphs (selectable only for the matching framework). */
export const ICON_KEYS = ['dashboard', 'browser', 'support', 'finance', 'testing', 'education', 'travel', 'mobile', 'gaming', 'blockchain', 'design', 'database', 'playwright', 'pytest', 'vitest'] as const;
export const COLOR_KEYS = ['emerald', 'indigo', 'amber', 'sky', 'pink', 'teal', 'rose', 'violet', 'orange'] as const;
/** Test framework a project reports from. Set at creation, immutable after. */
export const TEST_FRAMEWORKS = ['playwright', 'pytest', 'vitest'] as const;

export const CreateProjectBody = z
  .object({
    name: z.string().min(1).max(80),
    description: z.string().max(500).optional(),
    icon: z.enum(ICON_KEYS).optional(),
    color: z.enum(COLOR_KEYS).optional(),
    testFramework: z.enum(TEST_FRAMEWORKS).optional(),
  })
  .openapi('CreateProjectBody');

export const UpdateProjectBody = z
  .object({
    name: z.string().min(1).max(80),
    description: z.string().max(500).optional(),
    icon: z.enum(ICON_KEYS).optional(),
    color: z.enum(COLOR_KEYS).optional(),
  })
  .openapi('UpdateProjectBody');

/** Trim a string field; empty/whitespace → null. */
export function blankToNull(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Aggregate health for a project, derived from its recent runs. */
export const ProjectStats = z
  .object({
    status: z.enum(['pass', 'fail', 'flaky']),
    passRate: z.number(),
    runCount: z.number().int(),
    testsCount: z.number().int(),
    /** Mean wall-clock run duration (seconds) over the last 15 finalized runs; null if none. */
    avgDurationSec: z.number().nullable(),
    lastRunAt: z.string().datetime(),
    /** Branch of the most recent finalized run (not the project's default branch). */
    branch: z.string().nullable(),
    ciProvider: z.string().nullable(),
    /** Repo slug + CI run URL of the most recent finalized run, lets the client
     *  link the branch out to the provider (github/gitlab) via gitBranchUrl. */
    repository: z.string().nullable(),
    ciRunUrl: z.string().nullable(),
  })
  .openapi('ProjectStats');

/** One bar in a project's mini run chart. */
export const RunBar = z
  .object({
    startedAt: z.string().datetime(),
    total: z.number().int(),
    /** Disjoint passed (excludes flaky), segments sum to `total`, as elsewhere. */
    passed: z.number().int(),
    failed: z.number().int(),
    flaky: z.number().int(),
    skipped: z.number().int(),
    durationSec: z.number().nullable(),
    commitSha: z.string().nullable(),
    branch: z.string().nullable(),
  })
  .openapi('RunBar');

export const ProjectSummary = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    description: z.string().nullable(),
    icon: z.string().nullable(),
    color: z.string().nullable(),
    /** Which test framework reports here; null = legacy project, treat as 'playwright'. */
    testFramework: z.enum(TEST_FRAMEWORKS).nullable(),
    createdAt: z.string().datetime(),
    /** Null until the project has at least one finalized run. */
    stats: ProjectStats.nullable(),
    /** Last ~8 finalized runs, oldest → newest (for the mini chart). */
    chartRuns: z.array(RunBar),
  })
  .openapi('ProjectSummary');

export const ProjectListResponse = z
  .object({ projects: z.array(ProjectSummary) })
  .openapi('ProjectListResponse');

// ---- Rollup ----

export interface ProjectRollup {
  stats: z.infer<typeof ProjectStats> | null;
  chartRuns: z.infer<typeof RunBar>[];
}

const EMPTY_ROLLUP: ProjectRollup = { stats: null, chartRuns: [] };

function toRunBar(r: Run): z.infer<typeof RunBar> {
  const total = r.statTotal ?? 0;
  const failed = r.statFailed ?? 0;
  const flaky = r.statFlaky ?? 0;
  const skipped = r.statSkipped ?? 0;
  // statPassed is stored incl. flaky (so pass-rate counts flaky as a pass). The
  // chart segments are the *disjoint* breakdown, passed + flaky + failed +
  // skipped = total, matching CountDots / the run-detail summary.
  const passed = Math.max(0, (r.statPassed ?? Math.max(total - failed - skipped, 0)) - flaky);
  const durationSec = r.finishedAt
    ? Math.max(0, Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000))
    : null;
  return {
    startedAt: r.startedAt.toISOString(),
    total,
    passed,
    failed,
    flaky,
    skipped,
    durationSec,
    commitSha: r.commitSha,
    branch: r.branch,
  };
}

/**
 * Derive a project's rollup from its most-recent runs (passed newest-first).
 * Only **finalized** runs (those with stored stats) count toward health and the
 * chart; `runCount` is the project's total run count (running runs included).
 */
export function buildProjectRollup(recentRuns: Run[], totalRunCount: number): ProjectRollup {
  const finalized = recentRuns.filter((r) => r.statTotal !== null);
  if (finalized.length === 0) return EMPTY_ROLLUP;

  const latest = finalized[0]!;
  const last15 = finalized.slice(0, 15);
  const sumPassed = last15.reduce((a, r) => a + (r.statPassed ?? 0), 0);
  const sumTotal = last15.reduce((a, r) => a + (r.statTotal ?? 0), 0);
  const passRate = sumTotal > 0 ? Math.round((sumPassed / sumTotal) * 1000) / 10 : 0;
  const status: 'pass' | 'fail' | 'flaky' =
    (latest.statFailed ?? 0) > 0 ? 'fail' : (latest.statFlaky ?? 0) > 0 ? 'flaky' : 'pass';

  // Mean wall-clock duration over the last 15 finalized runs that have a finishedAt.
  const durations = last15
    .filter((r) => r.finishedAt)
    .map((r) => (r.finishedAt!.getTime() - r.startedAt.getTime()) / 1000);
  const avgDurationSec =
    durations.length > 0
      ? Math.round(durations.reduce((a, d) => a + d, 0) / durations.length)
      : null;

  return {
    stats: {
      status,
      passRate,
      runCount: totalRunCount,
      testsCount: latest.statTotal ?? 0,
      avgDurationSec,
      lastRunAt: latest.startedAt.toISOString(),
      branch: latest.branch,
      ciProvider: latest.ciProvider,
      repository: latest.repository,
      ciRunUrl: latest.ciRunUrl,
    },
    chartRuns: finalized.slice(0, 8).reverse().map(toRunBar),
  };
}

/**
 * Optional run-date range shared by the test-list endpoints (explorer, flaky,
 * failing). When set, only finalized runs whose `startedAt` falls within the
 * range are aggregated (still bounded by each endpoint's recent-run window).
 * ISO-8601 datetimes, the frontend sends the day's start/end instants.
 */
export const TestDateRangeQuery = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
});

// ---- Test explorer (Phase 9a) ----

export const TestCaseSummary = z
  .object({
    testId: z.string(),
    title: z.string(),
    titlePath: z.array(z.string()),
    file: z.string(),
    status: z.enum(['passed', 'failed', 'flaky', 'skipped']),
    durationMs: z.number().int(),
    /** Retry index of the final attempt (0 = ran once). */
    retries: z.number().int(),
    /** 1-based source line of the test (null for runs before line capture). */
    line: z.number().int().nullable(),
    lastRunAt: z.string().datetime(),
    /** Whether this test is currently quarantined (its failures do not mark a run failed). */
    quarantined: z.boolean(),
  })
  .openapi('TestCaseSummary');

export const TestExplorerResponse = z
  .object({
    tests: z.array(TestCaseSummary),
    specFileCount: z.number().int(),
  })
  .openapi('TestExplorerResponse');

// ---- Flaky tests (Phase 10) ----

export const FlakyTestSummary = TestCaseSummary.extend({
  /** How many of the windowed runs this test was flaky in. */
  flakeCount: z.number().int(),
}).openapi('FlakyTestSummary');

export const FlakyTestsResponse = z
  .object({
    tests: z.array(FlakyTestSummary),
    /** Number of recent finalized runs scanned (≤ 10). */
    runWindow: z.number().int(),
  })
  .openapi('FlakyTestsResponse');

/** One day's flaky-test count in the trend chart. */
export const FlakyTrendPoint = z
  .object({
    /** Calendar day (YYYY-MM-DD, UTC) the runs were recorded. */
    date: z.string(),
    /** Total flaky tests across that day's finalized runs. */
    count: z.number().int(),
  })
  .openapi('FlakyTrendPoint');

export const FlakyTrendResponse = z
  .object({
    /** Days that had ≥1 flaky test, oldest → newest (days with none are omitted). */
    points: z.array(FlakyTrendPoint),
  })
  .openapi('FlakyTrendResponse');

// ---- Failing tests ----

export const FailingTestSummary = TestCaseSummary.extend({
  /** How many of the windowed runs this test failed in. */
  failCount: z.number().int(),
}).openapi('FailingTestSummary');

export const FailingTestsResponse = z
  .object({
    tests: z.array(FailingTestSummary),
    /** Number of recent finalized runs scanned (≤ 15). */
    runWindow: z.number().int(),
  })
  .openapi('FailingTestsResponse');

// ---- Test detail (Phase 9b) ----

/** One run in a test's history strip/list. */
export const TestHistoryEntry = z
  .object({
    runId: z.string().uuid(),
    status: z.enum(['passed', 'failed', 'flaky', 'skipped']),
    commitSha: z.string().nullable(),
    branch: z.string().nullable(),
    durationMs: z.number().int(),
    startedAt: z.string().datetime(),
  })
  .openapi('TestHistoryEntry');

/** A run's git context (for View-source links + source fetch). */
export const RunGitRef = z
  .object({
    id: z.string().uuid(),
    commitSha: z.string().nullable(),
    branch: z.string().nullable(),
    repository: z.string().nullable(),
    ciProvider: z.string().nullable(),
    ciRunUrl: z.string().nullable(),
  })
  .openapi('RunGitRef');

/** The run whose uploaded spec source we display (latest available version). */
export const TestSourceRef = RunGitRef.extend({
  /** The test's line in *this* version, so panel + View-source line agree. */
  line: z.number().int().nullable(),
}).openapi('TestSourceRef');

export const TestDetailResponse = z
  .object({
    test: TestCaseSummary,
    history: z.array(TestHistoryEntry),
    latestRun: RunGitRef.nullable(),
    source: TestSourceRef.nullable(),
  })
  .openapi('TestDetailResponse');

/** DB row → response shape. Never exposes ownerUserId. */
export function serializeProject(
  p: Project,
  rollup: ProjectRollup = EMPTY_ROLLUP,
): z.infer<typeof ProjectSummary> {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    icon: p.icon,
    color: p.color,
    testFramework: p.testFramework,
    createdAt: p.createdAt.toISOString(),
    stats: rollup.stats,
    chartRuns: rollup.chartRuns,
  };
}

/** Who quarantined a test. Null when the user has since been deleted. */
export const QuarantineActor = z
  .object({ id: z.string().uuid(), name: z.string().nullable(), email: z.string() })
  .openapi('QuarantineActor');

/** One run's outcome for a quarantined test, newest first. */
export const QuarantineHistoryEntry = z
  .object({
    runId: z.string().uuid(),
    status: z.enum(['passed', 'failed', 'flaky', 'skipped']),
    startedAt: z.string().datetime(),
  })
  .openapi('QuarantineHistoryEntry');

/** One quarantine entry: the test, who parked it and when. */
export const QuarantineEntry = z
  .object({
    testId: z.string(),
    // Denormalized off the execution at the time of quarantining. Nullable for entries
    // created before we had them, and because Playwright's testId carries no title.
    file: z.string().nullable(),
    title: z.string().nullable(),
    reason: z.string().nullable(),
    quarantinedByUserId: z.string().uuid().nullable(),
    /** Resolved from the control plane; null if the user was deleted. */
    quarantinedBy: QuarantineActor.nullable(),
    createdAt: z.string(),
    /** Recent per-run outcomes, newest first (bounded window). */
    history: z.array(QuarantineHistoryEntry),
    /**
     * Consecutive passes counting back from the latest run that ran this test. The
     * un-quarantine signal: a test passing for weeks is a candidate to come out.
     */
    consecutivePasses: z.number().int(),
  })
  .openapi('QuarantineEntry');

export const QuarantineListResponse = z
  .object({ entries: z.array(QuarantineEntry) })
  .openapi('QuarantineListResponse');

export const AddQuarantineBody = z
  .object({
    testId: z.string().min(1).max(1024),
    file: z.string().max(1024).optional(),
    title: z.string().max(1024).optional(),
    reason: z.string().max(2048).optional(),
  })
  .openapi('AddQuarantineBody');

export function serializeQuarantineEntry(
  q: QuarantinedTest,
  extra?: {
    actor?: z.infer<typeof QuarantineActor> | null;
    history?: z.infer<typeof QuarantineHistoryEntry>[];
    consecutivePasses?: number;
  },
): z.infer<typeof QuarantineEntry> {
  return {
    testId: q.testId,
    file: q.file,
    title: q.title,
    reason: q.reason,
    quarantinedByUserId: q.quarantinedByUserId,
    quarantinedBy: extra?.actor ?? null,
    createdAt: q.createdAt.toISOString(),
    history: extra?.history ?? [],
    consecutivePasses: extra?.consecutivePasses ?? 0,
  };
}
