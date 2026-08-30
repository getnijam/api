import { rateLimiter } from 'hono-rate-limiter';
import type { Context } from 'hono';
import { apiError } from '../lib/errors.js';

const ipKey = (c: Context): string =>
  c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'unknown';

const limited = (message?: string) => (c: Context) =>
  c.json(apiError('RATE_LIMITED', message ? { message } : {}), 429);

export const signupLimit = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 5,
  keyGenerator: (c) => `signup:${ipKey(c)}`,
  handler: limited(),
});

export const loginLimit = rateLimiter({
  windowMs: 5 * 60 * 1000, // 5 minutes
  limit: 10,
  keyGenerator: (c) => `login:${ipKey(c)}`,
  handler: limited(),
});

export const resendLimit = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  limit: 1,
  keyGenerator: (c) => `resend:${ipKey(c)}`,
  handler: limited('Please wait a minute before requesting another verification email.'),
});

export const forgotPasswordLimit = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 5,
  keyGenerator: (c) => `forgot:${ipKey(c)}`,
  handler: limited(),
});

// Impersonation start. Internal-only already, this is the backstop against a
// compromised staff session walking the uuid space or scripting a bulk sweep.
export const impersonateLimit = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 20,
  keyGenerator: (c) => `impersonate:${ipKey(c)}`,
  handler: limited(),
});

// Slack "send test message", admin-only, but each call posts to Slack, so cap it.
export const slackTestLimit = rateLimiter({
  windowMs: 60 * 1000, // 1 minute
  limit: 5,
  keyGenerator: (c) => `slacktest:${ipKey(c)}`,
  handler: limited('Please wait a minute before sending another test message.'),
});

// In-product feedback. Session-authed already, so this is a spam backstop rather than
// a security control; it sits before requireAuth (which is why it keys on IP, not the
// user) so a flood never reaches the DB or the Slack webhook.
export const feedbackLimit = rateLimiter({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 20,
  keyGenerator: (c) => `feedback:${ipKey(c)}`,
  handler: limited('You have sent a lot of feedback recently. Please try again later.'),
});
