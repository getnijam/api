import type { CheckConclusion, CheckOutput } from './github-api.js';

/**
 * Pure builders for the GitHub PR check + sticky comment. `status` is the run's
 * display outcome: failed → red check, passed/flaky → green check.
 */
export type RunDisplayStatus = 'passed' | 'failed' | 'flaky';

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
}

// Hidden marker so the sticky comment is identifiable even outside our own records.
export const COMMENT_MARKER = '<!-- nijam:pr-comment -->';

const ICON: Record<RunDisplayStatus, string> = { passed: '✅', flaky: '⚠️', failed: '❌' };
const LABEL: Record<RunDisplayStatus, string> = {
  passed: 'Passed',
  flaky: 'Passed with flakes',
  failed: 'Failed',
};

// GitHub Markdown can't render inline SVG, so the framework "icon" is an emoji that
// matches each tool's mark (Playwright mask / Python / Vitest bolt).
const FRAMEWORK_ICON: Record<'playwright' | 'pytest' | 'vitest', string> = {
  playwright: '🎭',
  pytest: '🐍',
  vitest: '⚡️',
};
function frameworkIcon(framework: RunOutcome['framework']): string {
  return FRAMEWORK_ICON[framework ?? 'playwright'];
}

/** Flaky still merges green — only a hard failure turns the check red. */
export function conclusionFor(status: RunDisplayStatus): CheckConclusion {
  return status === 'failed' ? 'failure' : 'success';
}

function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function countLine(o: RunOutcome): string {
  const parts = [`${o.passed} passed`];
  if (o.flaky > 0) parts.push(`${o.flaky} flaky`);
  if (o.failed > 0) parts.push(`${o.failed} failed`);
  if (o.skipped > 0) parts.push(`${o.skipped} skipped`);
  return parts.join(' · ');
}

/** The check run's output panel (Checks tab). */
export function checkOutput(o: RunOutcome): CheckOutput {
  return {
    title: `${LABEL[o.status]} — ${countLine(o)}`,
    summary: `${ICON[o.status]} ${frameworkIcon(o.framework)} **${o.projectName}** · ${countLine(o)} · ${fmtDuration(o.durationSec)}\n\n[View full results on Nijam →](${o.runUrl})`,
  };
}

/** The sticky PR comment body (Markdown). */
export function buildComment(o: RunOutcome): string {
  const meta = [
    o.branch ? `branch \`${o.branch}\`` : null,
    o.commitSha ? `commit \`${o.commitSha.slice(0, 7)}\`` : null,
    fmtDuration(o.durationSec),
  ]
    .filter(Boolean)
    .join(' · ');
  return [
    COMMENT_MARKER,
    `### ${ICON[o.status]} Nijam — ${frameworkIcon(o.framework)} ${o.projectName}`,
    '',
    `**${LABEL[o.status]}** · ${countLine(o)}`,
    '',
    `[View full results →](${o.runUrl})`,
    '',
    `<sub>${meta}</sub>`,
  ].join('\n');
}
