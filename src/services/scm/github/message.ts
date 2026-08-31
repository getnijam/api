import {
  countLine,
  frameworkIcon,
  fmtDuration,
  ICON,
  metaLine,
  quarantineBlock,
  statusLabel,
} from '../format.js';
import type { RunDisplayStatus, RunOutcome } from '../types.js';
import type { CheckConclusion, CheckOutput } from './api.js';

/**
 * Pure builders for the GitHub PR check + sticky comment. The shared pieces (icons,
 * count line, duration) live in `../format.ts` so the GitLab note reads identically.
 */

// Hidden marker so the sticky comment is identifiable even outside our own records.
export const COMMENT_MARKER = '<!-- nijam:pr-comment -->';

/** Flaky still merges green, only a hard failure turns the check red. */
export function conclusionFor(status: RunDisplayStatus): CheckConclusion {
  return status === 'failed' ? 'failure' : 'success';
}

/** The check run's output panel (Checks tab). */
export function checkOutput(o: RunOutcome): CheckOutput {
  return {
    title: `${statusLabel(o)}, ${countLine(o)}`,
    summary: [
      `${ICON[o.status]} ${frameworkIcon(o.framework)} **${o.projectName}** · ${countLine(o)} · ${fmtDuration(o.durationSec)}`,
      quarantineBlock(o),
      '',
      `[View full results on Nijam →](${o.runUrl})`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

/** The sticky PR comment body (Markdown). */
export function buildComment(o: RunOutcome): string {
  return [
    COMMENT_MARKER,
    `### ${ICON[o.status]} Nijam, ${frameworkIcon(o.framework)} ${o.projectName}`,
    '',
    `**${statusLabel(o)}** · ${countLine(o)}`,
    quarantineBlock(o),
    '',
    `[View full results →](${o.runUrl})`,
    '',
    `<sub>${metaLine(o)}</sub>`,
  ].join('\n');
}
