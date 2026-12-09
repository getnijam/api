import { Resend } from 'resend';
import nodemailer from 'nodemailer';
import { ConfigError, envBoolean, envPositiveInt, envString } from '../lib/env.js';
import { log } from '../lib/logger.js';

const WEB_URL = process.env.WEB_URL ?? 'http://localhost:5173';

/**
 * How this instance sends email, first match wins:
 *   1. `SMTP_HOST`: any SMTP server. The standard way.
 *   2. `RESEND_API_KEY`: Resend's HTTP API, for hosts that block outbound SMTP.
 *   3. Neither: nothing is sent, and the link the email would carry is written to the
 *      API log, so an instance without a mailer can still verify accounts, reset
 *      passwords and accept invitations.
 *
 * `EMAIL_FROM` is required with either mailer. There is no built-in sender.
 */
export type MailerConfig =
  | { kind: 'resend'; apiKey: string; from: string }
  | {
      kind: 'smtp';
      host: string;
      port: number;
      secure: boolean;
      user: string | null;
      password: string | null;
      from: string;
    }
  | { kind: 'log' };

/** The sender, which every mailer needs. `mailerVariable` names the setting that turned the mailer on. */
function requireSender(mailerVariable: string): string {
  const from = envString('EMAIL_FROM');
  if (from) return from;
  throw new ConfigError(
    `EMAIL_FROM is required with ${mailerVariable}, for example "Nijam <nijam@example.com>".`,
  );
}

function readMailerConfig(): MailerConfig {
  const host = envString('SMTP_HOST');
  if (!host) {
    const resendKey = envString('RESEND_API_KEY');
    if (!resendKey) return { kind: 'log' };
    return { kind: 'resend', apiKey: resendKey, from: requireSender('RESEND_API_KEY') };
  }

  const from = requireSender('SMTP_HOST');
  const user = envString('SMTP_USER');
  const password = envString('SMTP_PASSWORD');
  if ((user === null) !== (password === null)) {
    throw new ConfigError('Set SMTP_USER and SMTP_PASSWORD together, or neither for a server without authentication.');
  }
  const port = envPositiveInt('SMTP_PORT') ?? 587;
  // Port 465 is implicit TLS; every other port starts plain and upgrades with STARTTLS.
  const secure = envString('SMTP_SECURE') === null ? port === 465 : envBoolean('SMTP_SECURE');
  return { kind: 'smtp', host, port, secure, user, password, from };
}

let cachedConfig: MailerConfig | undefined;

/** The mailer settings from env. Throws `ConfigError` on a partial setup, so call it at boot. */
export function mailerConfig(): MailerConfig {
  cachedConfig ??= readMailerConfig();
  return cachedConfig;
}

interface Mail {
  to: string;
  subject: string;
  html: string;
  /** What the email is, for logs and errors ("verification email"). */
  label: string;
  /** The link the email exists to deliver. Written to the log when there is no mailer. */
  link?: string;
}

let resendClient: Resend | undefined;
let smtpTransport: ReturnType<typeof nodemailer.createTransport> | undefined;

/** Send one email through the configured transport. Throws when a real send fails. */
async function deliver(mail: Mail): Promise<void> {
  const config = mailerConfig();

  if (config.kind === 'log') {
    // The link is a credential, but with no mailer the log is the only place it can go.
    // The recipient address is deliberately left out (no PII in logs).
    log.warn(
      { event: 'email.not_sent', email: mail.label, link: mail.link ?? null },
      `no mailer is configured, the ${mail.label} was not sent`,
    );
    return;
  }

  if (config.kind === 'resend') {
    resendClient ??= new Resend(config.apiKey);
    // Resend returns errors in the response body rather than throwing, surface them so
    // a failed send never silently passes (which would 201 with no email).
    const { error } = await resendClient.emails.send({
      from: config.from,
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
    });
    if (error) throw new Error(`Resend failed to send ${mail.label}: ${error.message}`);
    return;
  }

  smtpTransport ??= nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user && config.password ? { user: config.user, pass: config.password } : undefined,
  });
  await smtpTransport.sendMail({
    from: config.from,
    to: mail.to,
    subject: mail.subject,
    html: mail.html,
  });
}

export async function sendVerificationEmail(
  email: string,
  rawToken: string,
): Promise<void> {
  const url = `${WEB_URL}/verify?token=${rawToken}`;

  await deliver({
    label: 'verification email',
    link: url,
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

  await deliver({
    label: 'organization invitation email',
    link: url,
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
}

export async function sendPasswordResetEmail(email: string, rawToken: string): Promise<void> {
  const url = `${WEB_URL}/reset-password?token=${rawToken}`;

  await deliver({
    label: 'password reset email',
    link: url,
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

  await deliver({
    label: 'feedback notification',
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
}
