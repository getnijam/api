import type { RunDisplayStatus, RunOutcome } from './types.js';

/**
 * Pure presentation bits shared by every provider's message builder. GitHub and
 * GitLab render the same Markdown, so the run summary reads identically in a PR
 * comment and an MR note; only the wrappers around it differ.
 */

export const ICON: Record<RunDisplayStatus, string> = {
  passed: '✅',
  flaky: '⚠️',
  failed: '❌',
};

export const LABEL: Record<RunDisplayStatus, string> = {
  passed: 'Passed',
  flaky: 'Passed with flakes',
  failed: 'Failed',
};

/**
 * The headline label. `LABEL[status]` is not enough on its own: a run whose only failures
 * are quarantined resolves to `flaky`, and calling that "Passed with flakes" would be a
 * lie. A check that is green because of quarantine has to say so, everywhere it appears.
 * See plans/QUARANTINE_PLAN.md decision 8.
 */
export function statusLabel(o: RunOutcome): string {
  if (o.status !== 'failed' && o.quarantined > 0) {
    return `Passed, ${o.quarantined} quarantined ${o.quarantined === 1 ? 'test' : 'tests'} failed`;
  }
  return LABEL[o.status];
}

/**
 * The Markdown block naming the quarantined tests that failed, for the PR comment, the
 * MR note and the check output panel. Empty string when there are none, so callers can
 * splice it in unconditionally.
 */
export function quarantineBlock(o: RunOutcome): string {
  if (o.quarantined === 0) return '';
  const lines = o.quarantinedTests.map((t) => `- \`${t.title}\` <sub>${t.file}</sub>`);
  // The snapshot count is the authority; if an entry was removed since the run finalized
  // we may have fewer rows to name than the count, so say so rather than under-reporting.
  const unnamed = o.quarantined - o.quarantinedTests.length;
  if (unnamed > 0) lines.push(`- and ${unnamed} more`);
  return [
    '',
    '**Quarantined, not counted as a failure**',
    ...lines,
  ].join('\n');
}

// Neither GitHub nor GitLab Markdown renders inline SVG, so the framework "icon" is
// an emoji that matches each tool's mark (Playwright mask / Python / Vitest bolt).
const FRAMEWORK_ICON: Record<'playwright' | 'pytest' | 'vitest', string> = {
  playwright: '🎭',
  pytest: '🐍',
  vitest: '⚡️',
};

export function frameworkIcon(framework: RunOutcome['framework']): string {
  return FRAMEWORK_ICON[framework ?? 'playwright'];
}

export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

export function countLine(o: RunOutcome): string {
  const parts = [`${o.passed} passed`];
  if (o.flaky > 0) parts.push(`${o.flaky} flaky`);
  if (o.failed > 0) parts.push(`${o.failed} failed`);
  if (o.quarantined > 0) parts.push(`${o.quarantined} quarantined`);
  if (o.skipped > 0) parts.push(`${o.skipped} skipped`);
  return parts.join(' · ');
}

/** The `branch x · commit y · 3m 4s` footer under a comment/note. */
export function metaLine(o: RunOutcome): string {
  return [
    o.branch ? `branch \`${o.branch}\`` : null,
    o.commitSha ? `commit \`${o.commitSha.slice(0, 7)}\`` : null,
    fmtDuration(o.durationSec),
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The status/check label shown next to the run, e.g. `Nijam · web-e2e`. */
export function statusName(projectName: string): string {
  return `Nijam · ${projectName}`;
}

const webBase = (): string => (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');

export function runWebUrl(orgId: string, projectId: string, runId: string): string {
  return `${webBase()}/orgs/${orgId}/projects/${projectId}/runs/${runId}`;
}
