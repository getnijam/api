import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

const WEB_URL = process.env.WEB_URL ?? "http://localhost:5173";
// Sender must be on a Resend-verified domain. updates.nijam.dev is the verified
// sending subdomain; override with EMAIL_FROM if needed.
const EMAIL_FROM =
  process.env.EMAIL_FROM ?? "Nijam <noreply@updates.nijam.dev>";

export async function sendVerificationEmail(
  email: string,
  rawToken: string,
): Promise<void> {
  const url = `${WEB_URL}/verify?token=${rawToken}`;

  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    to: email,
    subject: "Verify your Nijam email",
    html: `
      <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; color: #1a1a1a;">
        <h2 style="margin: 0 0 16px; font-size: 20px;">Verify your email</h2>
        <p style="margin: 0 0 24px; line-height: 1.5;">Welcome to Nijam. Click the button below to verify your email and finish setting up your account.</p>
        <p style="margin: 0 0 32px;">
          <a href="${url}" style="display: inline-block; background: #111; color: #fff; padding: 12px 20px; text-decoration: none; border-radius: 6px; font-weight: 500;">Verify email</a>
        </p>
        <p style="margin: 0 0 8px; color: #666; font-size: 13px;">Or paste this link into your browser:</p>
        <p style="margin: 0 0 24px; color: #666; font-size: 13px; word-break: break-all;">${url}</p>
        <p style="margin: 0; color: #999; font-size: 12px;">This link expires in 24 hours. If you didn't sign up for Nijam, you can safely ignore this email.</p>
      </div>
    `,
  });

  // Resend returns errors in the response body rather than throwing, surface
  // them so a failed send never silently passes (which would 201 with no email).
  if (error) {
    throw new Error(
      `Resend failed to send verification email: ${error.message}`,
    );
  }
}

export async function sendOrgInviteEmail(
  email: string,
  rawToken: string,
  orgName: string,
  inviterName?: string | null,
): Promise<void> {
  const url = `${WEB_URL}/invite?token=${rawToken}`;
  const inviter = inviterName?.trim();
  const lead = inviter
    ? `${inviter} invited you to join <strong>${orgName}</strong> on Nijam.`
    : `You've been invited to join <strong>${orgName}</strong> on Nijam.`;

  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    to: email,
    subject: `You've been invited to ${orgName} on Nijam`,
    html: `
      <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; color: #1a1a1a;">
        <h2 style="margin: 0 0 16px; font-size: 20px;">Join ${orgName}</h2>
        <p style="margin: 0 0 24px; line-height: 1.5;">${lead} Nijam is where the team tracks Playwright test runs and flaky tests. Click below to accept the invitation.</p>
        <p style="margin: 0 0 32px;">
          <a href="${url}" style="display: inline-block; background: #111; color: #fff; padding: 12px 20px; text-decoration: none; border-radius: 6px; font-weight: 500;">Accept invitation</a>
        </p>
        <p style="margin: 0 0 8px; color: #666; font-size: 13px;">Or paste this link into your browser:</p>
        <p style="margin: 0 0 24px; color: #666; font-size: 13px; word-break: break-all;">${url}</p>
        <p style="margin: 0; color: #999; font-size: 12px;">This invitation expires in 7 days. If you weren't expecting it, you can safely ignore this email.</p>
      </div>
    `,
  });

  if (error) {
    throw new Error(`Resend failed to send org invite email: ${error.message}`);
  }
}

export async function sendPasswordResetEmail(email: string, rawToken: string): Promise<void> {
  const url = `${WEB_URL}/reset-password?token=${rawToken}`;

  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    to: email,
    subject: "Reset your Nijam password",
    html: `
      <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; color: #1a1a1a;">
        <h2 style="margin: 0 0 16px; font-size: 20px;">Reset your password</h2>
        <p style="margin: 0 0 24px; line-height: 1.5;">We received a request to reset your Nijam password. Click the button below to choose a new one.</p>
        <p style="margin: 0 0 32px;">
          <a href="${url}" style="display: inline-block; background: #111; color: #fff; padding: 12px 20px; text-decoration: none; border-radius: 6px; font-weight: 500;">Reset password</a>
        </p>
        <p style="margin: 0 0 8px; color: #666; font-size: 13px;">Or paste this link into your browser:</p>
        <p style="margin: 0 0 24px; color: #666; font-size: 13px; word-break: break-all;">${url}</p>
        <p style="margin: 0; color: #999; font-size: 12px;">This link expires in 1 hour. If you didn't request a password reset, you can safely ignore this email, your password won't change.</p>
      </div>
    `,
  });

  if (error) {
    throw new Error(`Resend failed to send password reset email: ${error.message}`);
  }
}

/** Escape user-supplied text before it goes into an email's HTML body. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface FeedbackEmailPayload {
  kind: string;
  message: string;
  reporterEmail: string;
  /** The reporter's user id. Impersonation takes a uuid and nothing else, so this is
   *  what makes a note directly actionable without a lookup. */
  reporterUserId: string;
  orgName?: string | null;
  path?: string;
  /** Presigned screenshot URL, when one was captured and uploaded. */
  screenshotUrl?: string | null;
}

/**
 * Product feedback landing in the founder's inbox. Unlike every other template here
 * this one is addressed to us, not to a customer, so it reads like a report: the note
 * first, the provenance under it. Sent only when FEEDBACK_NOTIFY_EMAIL is set.
 */
export async function sendFeedbackNotificationEmail(
  to: string,
  payload: FeedbackEmailPayload,
): Promise<void> {
  const meta = [
    `From: ${escapeHtml(payload.reporterEmail)}`,
    `User ID: ${escapeHtml(payload.reporterUserId)}`,
    payload.orgName ? `Org: ${escapeHtml(payload.orgName)}` : null,
    payload.path ? `Page: ${escapeHtml(payload.path)}` : null,
  ].filter(Boolean);

  const screenshot = payload.screenshotUrl
    ? `<p style="margin: 0 0 24px;"><a href="${payload.screenshotUrl}" style="color: #0f6d80;">View screenshot</a> (link expires in 7 days)</p>`
    : "";

  const { error } = await resend.emails.send({
    from: EMAIL_FROM,
    to,
    subject: `Nijam feedback (${payload.kind}) from ${payload.reporterEmail}`,
    html: `
      <div style="font-family: -apple-system, system-ui, sans-serif; max-width: 560px; margin: 0 auto; padding: 32px 24px; color: #1a1a1a;">
        <h2 style="margin: 0 0 16px; font-size: 20px;">New ${escapeHtml(payload.kind)} feedback</h2>
        <p style="margin: 0 0 24px; line-height: 1.6; white-space: pre-wrap;">${escapeHtml(payload.message)}</p>
        ${screenshot}
        <p style="margin: 0; color: #666; font-size: 13px; line-height: 1.6;">${meta.join("<br />")}</p>
      </div>
    `,
  });

  if (error) {
    throw new Error(`Resend failed to send feedback notification: ${error.message}`);
  }
}
