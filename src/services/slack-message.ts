import type { SlackMessagePayload } from './slack.js';

// Composes the Slack message for a finalized run, porting the design in
// plans/design_handoff_nijam_dashboard/design/slack_message.jsx. Two layouts:
// Block Kit (default) and "classic" (the same blocks inside a colored attachment).
// Pure & deterministic, no I/O, no env reads, so it's trivially testable.

export interface RunMessageTest {
  file: string;
  title: string;
  status: 'failed' | 'flaky';
  error?: string | null;
}

export interface RunMessageInput {
  webUrl: string;
  orgId: string;
  project: { id: string; name: string };
  run: {
    id: string;
    branch: string | null;
    commitSha: string | null;
    authorEmail: string | null;
    authorName: string | null;
    ciProvider: string | null;
    ciRunUrl: string | null;
  };
  counts: {
    passed: number;
    failed: number;
    flaky: number;
    skipped: number;
    /** How many of `failed` are quarantined, and so did not block the build. */
    quarantined?: number;
    durationSec: number | null;
  };
  topTests: RunMessageTest[];
  detailLevel: 'compact' | 'full';
  layout: 'classic' | 'blockkit';
}

interface StatusMeta {
  emoji: string;
  label: string;
  color: string; // Slack attachment hex (classic layout)
}

function statusMeta(counts: RunMessageInput['counts']): StatusMeta {
  // Quarantined failures do not block, so they never turn the message red. They do stop
  // it being a clean pass: amber, and the label says why. See plans/QUARANTINE_PLAN.md.
  const quarantined = counts.quarantined ?? 0;
  if (counts.failed - quarantined > 0) {
    return { emoji: '🔴', label: 'Tests failed', color: '#E01E5A' };
  }
  if (quarantined > 0) {
    const plural = quarantined === 1 ? 'test' : 'tests';
    return {
      emoji: '🟡',
      label: `Passed, ${quarantined} quarantined ${plural} failed`,
      color: '#ECB22E',
    };
  }
  if (counts.flaky > 0) return { emoji: '🟡', label: 'Passed with flaky tests', color: '#ECB22E' };
  return { emoji: '✅', label: 'All tests passed', color: '#2EB67D' };
}

const CI_LABELS: Record<string, string> = {
  github: 'GitHub Actions',
  gitlab: 'GitLab CI',
  circleci: 'CircleCI',
  bitbucket: 'Bitbucket Pipelines',
  generic: 'CI',
};

function ciLabel(provider: string | null): string | null {
  if (!provider) return null;
  return CI_LABELS[provider] ?? provider;
}

function formatDuration(sec: number | null): string | null {
  if (sec == null) return null;
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}m ${s}s` : `${m}m`;
}

function authorLabel(run: RunMessageInput['run']): string | null {
  if (run.authorName) return run.authorName;
  if (run.authorEmail) return run.authorEmail.split('@')[0]!;
  return null;
}

// Slack mrkdwn escapes &, <, >, important since error messages can contain them.
function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

// Wrap text in a mrkdwn inline-code span. A backtick in the content would break
// the span, and &<> render literally inside code (so esc() must NOT be applied).
function code(s: string): string {
  return `\`${s.replace(/`/g, '')}\``;
}

function runUrl(input: RunMessageInput): string {
  return `${input.webUrl}/orgs/${input.orgId}/projects/${input.project.id}/runs/${input.run.id}`;
}

/** Build the run's Slack message (blocks/attachments + fallback text). */
export function buildRunMessage(input: RunMessageInput): SlackMessagePayload {
  const meta = statusMeta(input.counts);
  const url = runUrl(input);
  const shortSha = input.run.commitSha ? input.run.commitSha.slice(0, 7) : null;
  const branch = input.run.branch;

  // Context line: project · #sha · `branch` · author · duration · via CI.
  const ctx: string[] = [`<${url}|${esc(input.project.name)}>`];
  if (shortSha) ctx.push(`#${shortSha}`);
  if (branch) ctx.push(code(branch));
  const author = authorLabel(input.run);
  if (author) ctx.push(esc(author));
  const dur = formatDuration(input.counts.durationSec);
  if (dur) ctx.push(dur);
  const ci = ciLabel(input.run.ciProvider);
  if (ci) ctx.push(`via ${esc(ci)}`);

  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: `${meta.emoji} ${meta.label}`, emoji: true } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: ctx.join(' · ') }] },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Passed*\n${input.counts.passed}` },
        { type: 'mrkdwn', text: `*Failed*\n${input.counts.failed}` },
        { type: 'mrkdwn', text: `*Flaky*\n${input.counts.flaky}` },
        { type: 'mrkdwn', text: `*Skipped*\n${input.counts.skipped}` },
        ...(input.counts.quarantined
          ? [{ type: 'mrkdwn' as const, text: `*Quarantined*\n${input.counts.quarantined}` }]
          : []),
      ],
    },
  ];

  // Full detail lists each failed/flaky test (capped) with its file › title and error.
  if (input.detailLevel === 'full' && input.topTests.length > 0) {
    const failed = input.topTests.filter((t) => t.status === 'failed').slice(0, 10);
    const flaky = input.topTests.filter((t) => t.status === 'flaky').slice(0, 10);
    if (failed.length) {
      blocks.push({ type: 'divider' });
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Failed (${failed.length})*\n${failed.map(renderTest).join('\n')}` },
      });
    }
    if (flaky.length) {
      blocks.push({
        type: 'section',
        text: { type: 'mrkdwn', text: `*Flaky (${flaky.length})*\n${flaky.map(renderTest).join('\n')}` },
      });
    }
  }

  const actions: unknown[] = [
    {
      type: 'button',
      text: { type: 'plain_text', text: 'View run on Nijam', emoji: true },
      url,
      style: 'primary',
    },
  ];
  if (input.run.ciRunUrl) {
    actions.push({
      type: 'button',
      text: { type: 'plain_text', text: 'View workflow', emoji: true },
      url: input.run.ciRunUrl,
    });
  }
  blocks.push({ type: 'actions', elements: actions });

  const countSummary = `${input.counts.failed} failed, ${input.counts.passed} passed${
    input.counts.flaky ? `, ${input.counts.flaky} flaky` : ''
  }${input.counts.quarantined ? `, ${input.counts.quarantined} quarantined` : ''}`;
  const text = `${meta.emoji} ${input.project.name}, ${meta.label}${branch ? ` on ${branch}` : ''} (${countSummary})`;

  // Classic = the same blocks wrapped in a colored attachment bar; Block Kit = top-level.
  if (input.layout === 'classic') {
    return { text, attachments: [{ color: meta.color, blocks }] };
  }
  return { text, blocks };
}

function renderTest(t: RunMessageTest): string {
  const head = `• ${code(t.file)} › ${esc(truncate(t.title, 80))}`;
  if (t.error) return `${head}\n   _${esc(truncate(t.error, 140))}_`;
  return head;
}
