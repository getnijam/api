import { z } from '@hono/zod-openapi';
import type { Run } from '../../db/schema/index.js';
import { OkResponse as SharedOkResponse } from '../orgs/member-schemas.js';

// ---- Request bodies (match the reporter's payload shapes) ----

export const CreateRunBody = z
  .object({
    projectId: z.string().uuid(),
    environment: z.string().optional(),
    startedAt: z.string().datetime(),
    commitSha: z.string().optional(),
    branch: z.string().optional(),
    // Coerced: the reporter sends PR numbers as strings (CI env vars are strings).
    prNumber: z.coerce.number().int().optional(),
    repository: z.string().optional(),
    authorEmail: z.string().optional(),
    authorName: z.string().optional(),
    // Who triggered the CI run (actor login), distinct from the commit author.
    triggeredBy: z.string().optional(),
    ciProvider: z.string().optional(),
    ciRunId: z.string().optional(),
    ciRunUrl: z.string().optional(),
    // Shard clubbing: ciRunId + ciRunAttempt form the correlation key so every
    // matrix shard of one CI run joins the same Nijam run; shardTotal/shardIndex
    // come from Playwright's `config.shard`.
    ciRunAttempt: z.string().optional(),
    // True when the reporter ran only the previous attempt's failed tests (set via
    // NIJAM_RERUN by the fetch-failed CLI). Surfaces as the "re-run of failed" tag.
    // A real boolean from the reporter (not z.coerce, which would map "false" → true).
    partialRerun: z.boolean().optional(),
    shardIndex: z.number().int().optional(),
    shardTotal: z.number().int().optional(),
  })
  .openapi('CreateRunBody');

export const RunStatsBody = z.object({
  total: z.number().int(),
  passed: z.number().int(),
  failed: z.number().int(),
  skipped: z.number().int(),
  flaky: z.number().int(),
});

export const FinalizeRunBody = z
  .object({
    status: z.enum(['passed', 'failed', 'timedout', 'interrupted']),
    finishedAt: z.string().datetime(),
    stats: RunStatsBody,
    // Which shard is finalizing, the run completes only once every shard reports.
    shardIndex: z.number().int().optional(),
  })
  .openapi('FinalizeRunBody');

// Body for the post-matrix completion step (POST /v1/runs/complete). Keyed by the
// shared CI identity (not a run id), since the final step is its own process.
export const CompleteRunBody = z
  .object({
    projectId: z.string().uuid(),
    /** CI run id every shard shared (e.g. GITHUB_RUN_ID). */
    ciRunId: z.string().min(1),
    /** Re-run attempt (e.g. GITHUB_RUN_ATTEMPT); defaults to '1', matching createRun. */
    ciRunAttempt: z.string().optional(),
  })
  .openapi('CompleteRunBody');

export const CompleteRunResponse = z
  .object({ ok: z.literal(true), completed: z.boolean() })
  .openapi('CompleteRunResponse');

// ---- Failed-tests fetch (re-run only what failed) ----

/** One failed test's identifiers, enough for any runner to filter to it. */
export const FailedTestIdentifier = z
  .object({
    /** Stable unique id (Playwright test.id, pytest nodeid, vitest task id). */
    testId: z.string(),
    /** Spec file (repo- or git-root-relative). */
    file: z.string(),
    /** 1-based source line of the test definition; null if not captured. */
    line: z.number().int().nullable(),
    title: z.string(),
    titlePath: z.array(z.string()),
    /** Playwright project name (null for pytest/vitest). */
    projectName: z.string().nullable(),
  })
  .openapi('FailedTestIdentifier');

export const FailedTestsResponse = z
  .object({
    /** The prior run these failures came from; null when there is no prior run. */
    runId: z.string().uuid().nullable(),
    ciRunId: z.string(),
    /** The prior run's attempt number; null when unknown / no prior run. */
    attempt: z.number().int().nullable(),
    tests: z.array(FailedTestIdentifier),
  })
  .openapi('FailedTestsResponse');

const ExecutionInput = z.object({
  id: z.string().uuid(),
  testId: z.string(),
  title: z.string(),
  titlePath: z.array(z.string()),
  file: z.string(),
  projectName: z.string().optional(),
  status: z.enum(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']),
  durationMs: z.number().int(),
  retry: z.number().int(),
  errorMessage: z.string().optional(),
  /** 1-based source line of the test definition (test.location.line). */
  line: z.number().int().optional(),
  startedAt: z.string().datetime(),
});

/** Max spec-file source we store inline (skip larger). */
export const SOURCE_MAX_BYTES = 256 * 1024;

export const UploadSourceBody = z
  .object({
    file: z.string().min(1),
    content: z.string().max(SOURCE_MAX_BYTES),
  })
  .openapi('UploadSourceBody');

export const SourceResponse = z
  .object({ file: z.string(), content: z.string() })
  .openapi('SourceResponse');

export const CreateExecutionsBody = z
  .object({
    executions: z.array(ExecutionInput).max(500),
    // The shard this batch came from (a batch is always one process/shard).
    shardIndex: z.number().int().optional(),
  })
  .openapi('CreateExecutionsBody');

// ---- Responses ----

export const RunCreatedResponse = z
  .object({
    id: z.string().uuid(),
    /** Dashboard URL for this run, the reporter prints it so CI logs are clickable. */
    url: z.string(),
  })
  .openapi('RunCreatedResponse');
// The `OkResponse` component in the spec is `{ ok: boolean }` (orgs/member-schemas.ts).
// These routes always answer `ok: true`, so this is that component narrowed, not a second
// schema under the same name: the spec generator keeps only the first one it sees.
export const OkResponse = SharedOkResponse.extend({ ok: z.literal(true) });

/** The run's planned suite, reported up front so the total + files show immediately. */
export const PlanRunBody = z
  .object({
    plannedTotal: z.number().int().nonnegative(),
    plannedFiles: z.array(z.string()),
  })
  .openapi('PlanRunBody');

/** Resolves the short `/r/:runId` link to the org + project needed for the full URL. */
export const RunLocationResponse = z
  .object({
    orgId: z.string().uuid(),
    projectId: z.string().uuid(),
    runId: z.string().uuid(),
  })
  .openapi('RunLocationResponse');

export const ArtifactKind = z.enum(['trace', 'screenshot', 'video']);

export const ArtifactUploadedResponse = z
  .object({
    id: z.string().uuid(),
    kind: ArtifactKind,
    sizeBytes: z.number().int(),
  })
  .openapi('ArtifactUploadedResponse');

/**
 * Response stats. Deliberately NOT `RunStatsBody` itself: that doubles as the reporter's
 * finalize payload, and `quarantined` is server-computed, never reported.
 */
export const RunStats = RunStatsBody.extend({
  /**
   * How many of `failed` were quarantined, and so did not make the run a failure. A
   * subset of `failed`, not a sibling of it. Non-zero means the run is green but not
   * clean, which the UI must render distinctly from a plain pass.
   * See plans/QUARANTINE_PLAN.md.
   */
  quarantined: z.number().int(),
}).nullable();

export const RunSummary = z
  .object({
    id: z.string().uuid(),
    projectId: z.string().uuid(),
    projectName: z.string(),
    status: z.string(),
    /** True once any failing execution has landed, drives the live "Failing" badge. */
    hadFailure: z.boolean(),
    environment: z.string().nullable(),
    commitSha: z.string().nullable(),
    branch: z.string().nullable(),
    prNumber: z.number().int().nullable(),
    repository: z.string().nullable(),
    authorEmail: z.string().nullable(),
    authorName: z.string().nullable(),
    /** Who triggered the CI run (actor login, may be a bot); null off-CI. Distinct
     *  from authorEmail/authorName, which are the last commit's author. */
    triggeredBy: z.string().nullable(),
    ciProvider: z.string().nullable(),
    ciRunId: z.string().nullable(),
    ciRunUrl: z.string().nullable(),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime().nullable(),
    stats: RunStats,
    /** Number of CI matrix shards clubbed into this run; null/1 = not sharded. */
    shardTotal: z.number().int().nullable(),
    /** Attempt number of this run within its CI run (re-run clubbing); null = non-CI. */
    ciRunAttempt: z.number().int().nullable(),
    /** True when this run re-ran only the previous attempt's failed tests. */
    partialRerun: z.boolean(),
    /** Attempts clubbed under this CI run (re-runs); 1 for a standalone run. */
    attemptCount: z.number().int(),
    /**
     * Status rolled up across all attempts of this CI run (passed/failed/flaky/
     * running). Null for a standalone run, the client uses the run's own status.
     */
    rolledUpStatus: z.string().nullable(),
    createdAt: z.string().datetime(),
  })
  .openapi('RunSummary');

export const RunListResponse = z
  .object({
    runs: z.array(RunSummary),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
    totalPages: z.number().int(),
  })
  .openapi('RunListResponse');

/** Sentinel `environment` filter value matching runs with no environment set. */
export const UNSET_ENV = '(unset)';

/** Distinct branches + authors + environments across a project's runs, for the filter selects. */
export const RunFiltersResponse = z
  .object({
    branches: z.array(z.string()),
    users: z.array(z.object({ email: z.string(), name: z.string().nullable() })),
    /** Distinct non-null environment tags reported by runs. */
    environments: z.array(z.string()),
    /** Whether any run has no environment (drives the "Unset" filter option). */
    hasUnset: z.boolean(),
  })
  .openapi('RunFiltersResponse');

/** Status filter is a partition over (status, statFlaky). */
export const RunStatusFilter = z.enum(['all', 'passed', 'failed', 'flaky', 'quarantined']);

export const RunFileSummary = z
  .object({
    file: z.string(),
    total: z.number().int(),
    passed: z.number().int(),
    failed: z.number().int(),
    flaky: z.number().int(),
    skipped: z.number().int(),
    /** How many of this file's `failed` tests are quarantined. A subset of `failed`. */
    quarantined: z.number().int(),
    // True for a planned spec file that hasn't run any test yet (shown as pending).
    pending: z.boolean(),
  })
  .openapi('RunFileSummary');

export const RunAggregate = z
  .object({
    total: z.number().int(),
    passed: z.number().int(),
    failed: z.number().int(),
    flaky: z.number().int(),
    skipped: z.number().int(),
    /** How many of `failed` are quarantined. A subset of `failed`, not a sibling. */
    quarantined: z.number().int(),
    durationSec: z.number().nullable(),
  })
  .openapi('RunAggregate');

// ---- Clubbed re-run attempts (one CI run's attempts grouped for the UI) ----

/** One attempt within a clubbed CI run, summarised for the attempt switcher. */
export const RunAttemptSummary = z
  .object({
    runId: z.string().uuid(),
    attempt: z.number().int().nullable(),
    status: z.string(),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime().nullable(),
    /** True when this attempt re-ran only the previous attempt's failed tests. */
    partialRerun: z.boolean(),
    stats: RunStats,
  })
  .openapi('RunAttemptSummary');

/** Rolled-up counts across all attempts; `recovered` = failed then later passed. */
export const RunGroupRollup = z
  .object({
    total: z.number().int(),
    passed: z.number().int(),
    failed: z.number().int(),
    flaky: z.number().int(),
    skipped: z.number().int(),
    recovered: z.number().int(),
  })
  .openapi('RunGroupRollup');

export const RunGroup = z
  .object({
    ciRunId: z.string(),
    /** Rolled-up status across attempts (passed/failed/flaky/running). */
    status: z.string(),
    attempts: z.array(RunAttemptSummary),
    rolledUp: RunGroupRollup,
  })
  .openapi('RunGroup');

export const RunDetailResponse = z
  .object({
    run: RunSummary,
    summary: RunAggregate,
    files: z.array(RunFileSummary),
    /**
     * Present only when this run is one attempt of a clubbed CI run (a re-run
     * happened). Carries every attempt + the cross-attempt rolled-up outcome.
     */
    group: RunGroup.nullable(),
  })
  .openapi('RunDetailResponse');

// ---- File detail (tests → attempts → artifacts) ----

export const ArtifactSummary = z
  .object({
    id: z.string().uuid(),
    kind: ArtifactKind,
    contentType: z.string(),
    sizeBytes: z.number().int(),
    name: z.string().nullable(),
    /**
     * Presigned R2 URL for media rendered inline (screenshot/video). Null for a
     * trace, its short-lived URL is minted on demand via `GET /v1/attachments/{id}/url`
     * (opened in the Playwright trace viewer), never prefetched.
     */
    url: z.string().nullable(),
  })
  .openapi('ArtifactSummary');

export const AttemptSummary = z
  .object({
    id: z.string().uuid(),
    retry: z.number().int(),
    status: z.string(),
    durationMs: z.number().int(),
    errorMessage: z.string().nullable(),
    /** CI matrix shard that ran this attempt; null = not sharded. */
    shardIndex: z.number().int().nullable(),
    startedAt: z.string().datetime(),
    artifacts: z.array(ArtifactSummary),
  })
  .openapi('AttemptSummary');

export const TestCase = z
  .object({
    testId: z.string(),
    title: z.string(),
    titlePath: z.array(z.string()),
    status: z.enum(['passed', 'failed', 'flaky', 'skipped']),
    /** Whether this test is currently quarantined (its failures do not mark a run failed). */
    quarantined: z.boolean(),
    attempts: z.array(AttemptSummary),
  })
  .openapi('TestCase');

export const RunFileTestsResponse = z
  .object({ file: z.string(), tests: z.array(TestCase) })
  .openapi('RunFileTestsResponse');

// ---- Timeline (browser project -> shard lane -> per-file Gantt bars) ----

export const RunTimelineBar = z
  .object({
    file: z.string(),
    offsetMs: z.number().int(),
    durationMs: z.number().int(),
    status: z.enum(['passed', 'failed', 'flaky', 'skipped']),
    total: z.number().int(),
    passed: z.number().int(),
    failed: z.number().int(),
    flaky: z.number().int(),
    skipped: z.number().int(),
    retried: z.boolean(),
    startedAt: z.string().datetime(),
  })
  .openapi('RunTimelineBar');

export const RunTimelineLane = z
  .object({
    /** CI matrix shard that ran this lane; null = not sharded. */
    shardIndex: z.number().int().nullable(),
    bars: z.array(RunTimelineBar),
  })
  .openapi('RunTimelineLane');

export const RunTimelineGroup = z
  .object({
    /** Playwright project (browser); null for non-Playwright or legacy runs. */
    projectName: z.string().nullable(),
    machineCount: z.number().int(),
    fileCount: z.number().int(),
    lanes: z.array(RunTimelineLane),
  })
  .openapi('RunTimelineGroup');

export const RunTimelineResponse = z
  .object({
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime().nullable(),
    wallMs: z.number().int(),
    groups: z.array(RunTimelineGroup),
  })
  .openapi('RunTimelineResponse');

/** A freshly-minted, short-lived (15 min) presigned URL for one artifact. */
export const ArtifactUrlResponse = z.object({ url: z.string() }).openapi('ArtifactUrlResponse');

// ---- Serializers (DB row -> response shape) ----

/**
 * Disjoint stat breakdown from a run's stored columns. statPassed is stored incl.
 * flaky (so buildProjectRollup's pass-rate counts flaky as a pass); the API exposes
 * the *disjoint* breakdown - matching buildRunDetail's summary, so the UI never
 * re-derives it. Null until the run is finalized.
 */
export function disjointStats(run: Run): z.infer<typeof RunStats> {
  if (run.statTotal === null) return null;
  return {
    total: run.statTotal,
    passed: Math.max(0, (run.statPassed ?? 0) - (run.statFlaky ?? 0)),
    failed: run.statFailed ?? 0,
    skipped: run.statSkipped ?? 0,
    flaky: run.statFlaky ?? 0,
    quarantined: run.quarantinedFailed,
  };
}

/** Extra clubbing fields, overriding the standalone defaults (attemptCount 1, no rollup). */
export interface RunSummaryExtra {
  attemptCount?: number;
  rolledUpStatus?: string | null;
}

export function serializeRun(
  run: Run,
  projectName: string,
  extra?: RunSummaryExtra,
): z.infer<typeof RunSummary> {
  return {
    id: run.id,
    projectId: run.projectId,
    projectName,
    status: run.status,
    hadFailure: run.hadFailure,
    environment: run.environment,
    commitSha: run.commitSha,
    branch: run.branch,
    prNumber: run.prNumber,
    repository: run.repository,
    authorEmail: run.authorEmail,
    authorName: run.authorName,
    triggeredBy: run.triggeredBy,
    ciProvider: run.ciProvider,
    ciRunId: run.ciRunId,
    ciRunUrl: run.ciRunUrl,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    stats: disjointStats(run),
    shardTotal: run.shardTotal,
    ciRunAttempt: run.ciRunAttempt,
    partialRerun: run.partialRerun,
    attemptCount: extra?.attemptCount ?? 1,
    rolledUpStatus: extra?.rolledUpStatus ?? null,
    createdAt: run.createdAt.toISOString(),
  };
}

export function serializeRunAttempt(run: Run): z.infer<typeof RunAttemptSummary> {
  return {
    runId: run.id,
    attempt: run.ciRunAttempt,
    status: run.status,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
    partialRerun: run.partialRerun,
    stats: disjointStats(run),
  };
}
