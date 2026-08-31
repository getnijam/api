import type { Project, Run } from '../../db/schema/index.js';
import type { QuarantinedFailure } from '../quarantine.js';

/**
 * The provider-agnostic contract behind the SCM integrations (GitHub PR checks +
 * comments, GitLab commit statuses + MR notes). The orchestration (gating, soft-fail,
 * health flips, which provider owns a run) lives in `dispatch.ts` and is identical for
 * both; a driver owns only the API calls and the message bodies. See plans/GITLAB_PLAN.md.
 */
export type ScmProvider = 'github' | 'gitlab';

export interface RunCounts {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
  /** How many of `failed` are quarantined, and so do not block. Absent = 0. */
  quarantined?: number;
}

/**
 * A run's display outcome: failed → red, passed/flaky → green (flaky still merges).
 * A run whose only failures are quarantined resolves to `flaky`, never `passed`: it is
 * green, but it is not clean, and the surfaces must say so. See plans/QUARANTINE_PLAN.md.
 */
export type RunDisplayStatus = 'passed' | 'failed' | 'flaky';

/** Everything a message builder needs, resolved once by the dispatcher. */
export interface RunOutcome {
  status: RunDisplayStatus;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
  durationSec: number;
  runUrl: string;
  projectName: string;
  /** Project's test framework; null = legacy project (treated as Playwright). */
  framework: 'playwright' | 'pytest' | 'vitest' | null;
  branch: string | null;
  commitSha: string | null;
  /** Failed tests that were quarantined at finalize, and the tests themselves. */
  quarantined: number;
  quarantinedTests: QuarantinedFailure[];
}

/**
 * The org's connection to one provider, reduced to what dispatch needs. `postChecks`
 * is the status/check toggle (GitHub `post_checks`, GitLab `post_statuses`).
 */
export interface ScmConnection {
  provider: ScmProvider;
  orgId: string;
  postChecks: boolean;
  postComments: boolean;
  status: 'connected' | 'error';
}

export interface StartedContext {
  run: Run;
  project: Project;
  connection: ScmConnection;
}

export interface FinalizedContext {
  run: Run & { project: Project };
  connection: ScmConnection;
  outcome: RunOutcome;
}

export interface ScmDriver {
  readonly provider: ScmProvider;
  /** Env present on this server at all. Cheap, never throws. */
  configured(): boolean;
  /** The org's connection + its posting toggles, or null when not connected. */
  connection(orgId: string): Promise<ScmConnection | null>;
  /** Per-project override, or null to inherit (post on every branch). */
  projectSetting(projectId: string): Promise<{ enabled: boolean; branches: string[] } | null>;
  /**
   * Post the in-progress signal. Called only when the run has a commit sha and the
   * status/check toggle is on. Returns whether it reached the provider (a call that
   * no-ops must not clear a stale `error` health).
   */
  onRunStarted(ctx: StartedContext): Promise<boolean>;
  /** Conclude the status/check and upsert the sticky comment/note. Same return contract. */
  onRunFinalized(ctx: FinalizedContext): Promise<boolean>;
  markError(orgId: string, message: string): Promise<void>;
  clearError(orgId: string): Promise<void>;
}
