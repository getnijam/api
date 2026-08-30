import { Readable } from 'node:stream';
import { eq } from 'drizzle-orm';
import * as Sentry from '@sentry/node';
import { db } from '../db/client.js';
import { feedback, orgs } from '../db/schema/index.js';
import type { Feedback, FeedbackContext, FeedbackKind } from '../db/schema/index.js';
import type { User } from '../db/schema/index.js';
import { putObject, presignGet } from './storage.js';
import { sendFeedbackNotificationEmail } from './email.js';
import { log } from '../lib/logger.js';

// The screenshot link we hand ourselves has to outlive a weekend of triage, but it
// is a presigned URL in a Slack message, so it should not live forever either.
const SCREENSHOT_URL_TTL_SECONDS = 7 * 24 * 60 * 60;

// Bound every outbound notification so a hung Slack can never stall the submit that
// triggered it. Mirrors SLACK_TIMEOUT_MS in services/slack.ts.
const NOTIFY_TIMEOUT_MS = 8000;

// Where feedback email goes when FEEDBACK_NOTIFY_EMAIL is unset. Defaulted in code
// rather than left to configuration (as EMAIL_FROM is) so the channel works in every
// environment without a deploy setting; nijam.dev receives mail via Zoho.
const NOTIFY_EMAIL_FALLBACK = 'support@nijam.dev';

const KIND_LEAD: Record<FeedbackKind, string> = {
  bug: 'Bug report',
  idea: 'Idea',
  other: 'Feedback',
};

export interface CreateFeedbackInput {
  kind: FeedbackKind;
  message: string;
  orgId?: string | null;
  context: FeedbackContext;
  /** Base64 WebP, already size-checked by the route's zod schema. */
  screenshot?: string | null;
  screenshotDeclined: boolean;
  userAgent?: string | null;
}

/** Managed-R2 key for a note's screenshot. Control-plane asset, never BYOC-routed. */
function screenshotKey(feedbackId: string): string {
  return `feedback/${feedbackId}.webp`;
}

/**
 * Store a note, then tell the founder about it.
 *
 * The row is written first so the screenshot has an id to be keyed by, and both the
 * upload and the notification are soft-fail: a wedged R2 or a revoked Slack webhook
 * must never turn "I found a bug" into a 500 for the person reporting it.
 */
export async function createFeedback(user: User, input: CreateFeedbackInput): Promise<Feedback> {
  const [row] = await db
    .insert(feedback)
    .values({
      userId: user.id,
      orgId: input.orgId ?? null,
      kind: input.kind,
      message: input.message,
      context: input.context,
      screenshotDeclined: input.screenshotDeclined,
      userAgent: input.userAgent ?? null,
    })
    .returning();

  let stored = row!;
  if (input.screenshot) {
    const key = await uploadScreenshot(stored.id, input.screenshot);
    if (key) {
      const [updated] = await db
        .update(feedback)
        .set({ screenshotKey: key })
        .where(eq(feedback.id, stored.id))
        .returning();
      stored = updated!;
    }
  }

  void notifyFeedback(stored, user);
  return stored;
}

/** Push the image to managed R2. Returns the key, or null if the upload failed. */
async function uploadScreenshot(feedbackId: string, base64: string): Promise<string | null> {
  const key = screenshotKey(feedbackId);
  try {
    const body = Buffer.from(base64, 'base64');
    await putObject({ key, body: Readable.from(body), contentType: 'image/webp' });
    return key;
  } catch (err) {
    // Soft-fail: the note itself is already saved and is the part that matters.
    Sentry.captureException(err);
    log.error({ event: 'feedback.screenshot.failed', feedbackId, err }, 'feedback screenshot upload failed');
    return null;
  }
}

/**
 * Fan the note out. Slack is the inbox when a webhook is set; email always sends (it
 * defaults to the support address), so a note is never announced nowhere. Both are
 * best-effort, and a failure in one does not stop the other.
 */
async function notifyFeedback(row: Feedback, user: User): Promise<void> {
  try {
    const orgName = await resolveOrgName(row.orgId);
    const screenshotUrl = row.screenshotKey
      ? await presignGet(row.screenshotKey, { expiresIn: SCREENSHOT_URL_TTL_SECONDS })
      : null;

    await Promise.all([
      postToSlack(row, user, orgName, screenshotUrl),
      emailFounder(row, user, orgName, screenshotUrl),
    ]);
  } catch (err) {
    Sentry.captureException(err);
    log.error({ event: 'feedback.notify.failed', feedbackId: row.id, err }, 'feedback notification failed');
  }
}

async function resolveOrgName(orgId: string | null): Promise<string | null> {
  if (!orgId) return null;
  const org = await db.query.orgs.findFirst({
    where: eq(orgs.id, orgId),
    columns: { name: true },
  });
  return org?.name ?? null;
}

/**
 * Post to the founder's own incoming webhook. Deliberately NOT the per-org Slack bot
 * integration: those tokens and channels belong to customers, this goes to us.
 */
async function postToSlack(
  row: Feedback,
  user: User,
  orgName: string | null,
  screenshotUrl: string | null,
): Promise<void> {
  const webhook = process.env.FEEDBACK_SLACK_WEBHOOK_URL;
  if (!webhook) return;

  const meta = [`<mailto:${user.email}|${user.email}>`, `\`${user.id}\``];
  if (orgName) meta.push(orgName);
  if (row.context.path) meta.push(`\`${row.context.path}\``);

  const blocks: Record<string, unknown>[] = [
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `*${KIND_LEAD[row.kind]}*\n${row.message}` },
    },
    { type: 'context', elements: [{ type: 'mrkdwn', text: meta.join('  ·  ') }] },
  ];

  if (screenshotUrl) {
    blocks.push({
      type: 'image',
      image_url: screenshotUrl,
      alt_text: 'Screenshot captured when the feedback was sent',
    });
  } else if (row.screenshotDeclined) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: '_Screenshot not included_' }],
    });
  }

  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: `${KIND_LEAD[row.kind]} from ${user.email}`, blocks }),
    signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`Slack feedback webhook returned ${res.status}`);
  }
}

async function emailFounder(
  row: Feedback,
  user: User,
  orgName: string | null,
  screenshotUrl: string | null,
): Promise<void> {
  // Unset falls back to the support inbox. Set explicitly to an empty string to turn
  // the email off, which is what you want locally, where every test submission would
  // otherwise mail support.
  const configured = process.env.FEEDBACK_NOTIFY_EMAIL;
  const to = configured === undefined ? NOTIFY_EMAIL_FALLBACK : configured.trim();
  if (!to) return;

  await sendFeedbackNotificationEmail(to, {
    kind: row.kind,
    message: row.message,
    reporterEmail: user.email,
    reporterUserId: user.id,
    orgName,
    path: row.context.path,
    screenshotUrl,
  });
}
