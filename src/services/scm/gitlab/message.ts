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
import type { CommitStatusState } from './api.js';

/**
 * Pure builders for the GitLab commit status + sticky MR note. The note body comes
 * from the same shared pieces as the GitHub PR comment, since GitLab renders the same
 * Markdown; only the marker differs.
 */

// Hidden marker so the sticky note is identifiable even outside our own records.
export const NOTE_MARKER = '<!-- nijam:mr-note -->';

/** Flaky still merges green, only a hard failure turns the status red. */
export function stateFor(status: RunDisplayStatus): CommitStatusState {
  return status === 'failed' ? 'failed' : 'success';
}

/** The one-line status description (GitLab truncates at 255 chars). */
export function statusDescription(o: RunOutcome): string {
  return `${statusLabel(o)}, ${countLine(o)} · ${fmtDuration(o.durationSec)}`;
}

/** The sticky merge-request note body (Markdown). */
export function buildNote(o: RunOutcome): string {
  return [
    NOTE_MARKER,
    `### ${ICON[o.status]} Nijam, ${frameworkIcon(o.framework)} ${o.projectName}`,
    '',
    `**${statusLabel(o)}** · ${countLine(o)}`,
    // Spread, not a bare value: an empty block would otherwise leave a stray blank line
    // in every ordinary run's comment.
    ...(o.quarantined > 0 ? [quarantineBlock(o)] : []),
    '',
    `[View full results →](${o.runUrl})`,
    '',
    `<sub>${metaLine(o)}</sub>`,
  ].join('\n');
}
