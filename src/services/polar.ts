import { Polar } from '@polar-sh/sdk';
import { validateEvent, WebhookVerificationError } from '@polar-sh/sdk/webhooks';
import { HttpError } from '../lib/errors.js';

// Lazy, memoized client, importing this file has no side effects, so the server
// boots without Polar configured; a missing token surfaces only when a checkout/
// portal/webhook is actually exercised (mirrors services/storage.ts `getR2`).
let client: Polar | null = null;

/** Whether a checkout/portal can be created (token + product both set). */
export function billingConfigured(): boolean {
  return Boolean(process.env.POLAR_ACCESS_TOKEN && process.env.POLAR_PRODUCT_ID);
}

function getPolar(): Polar {
  if (client) return client;
  const accessToken = process.env.POLAR_ACCESS_TOKEN;
  if (!accessToken) throw new HttpError(503, 'BILLING_NOT_CONFIGURED');
  client = new Polar({
    accessToken,
    server: process.env.POLAR_SERVER === 'production' ? 'production' : 'sandbox',
  });
  return client;
}

function webUrl(): string {
  return (process.env.WEB_URL ?? 'http://localhost:5173').replace(/\/+$/, '');
}

/**
 * Hosted checkout URL to upgrade an org to Pro. We key the Polar customer by our `orgId`
 * (`externalCustomerId`), so Polar creates/links exactly one customer per org with no
 * pre-provisioning, and webhooks come back tagged with it.
 */
export async function createCheckoutUrl(orgId: string, customerEmail?: string): Promise<string> {
  const productId = process.env.POLAR_PRODUCT_ID;
  if (!productId) throw new HttpError(503, 'BILLING_NOT_CONFIGURED');
  const checkout = await getPolar().checkouts.create({
    products: [productId],
    externalCustomerId: orgId,
    customerEmail,
    successUrl: `${webUrl()}/orgs/${orgId}/billing?upgraded=1`,
    metadata: { orgId },
  });
  return checkout.url;
}

/**
 * True when a Polar checkout failed because the email is already taken by another customer
 * in our Polar organization (Polar enforces one customer per email). The checkout route
 * retries such a failure with a sub-addressed email. Kept resilient to SDK error-class
 * churn: matches the 422 status plus an email mention in the body, not a specific class.
 */
export function isDuplicateEmailError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { statusCode?: number }).statusCode;
  const body = (err as { body?: unknown }).body;
  const text = typeof body === 'string' ? body : '';
  return status === 422 && /email/i.test(text) && /(exist|already|unique|taken)/i.test(text);
}

/** Hosted customer-portal URL (manage card, invoices, cancel). Pro orgs only. */
export async function createPortalUrl(orgId: string): Promise<string> {
  const session = await getPolar().customerSessions.create({ externalCustomerId: orgId });
  return session.customerPortalUrl;
}

/**
 * Push a usage event to Polar's meter for a Pro org, one event per ingest batch,
 * summed by the `test_credits` meter via `metadata.credits`. `credits` is
 * framework-weighted (1 per Playwright test, 0.01 per pytest/Vitest test), so it
 * can be fractional; Polar's meter sums it and prices it at $0.001/credit.
 * **Soft-fails** (never breaks ingest; the local counter still records). The
 * deterministic `externalId` lets Polar dedupe a retried/redelivered push. Caller
 * gates on `billingConfigured()`.
 *
 * NOTE: the Polar product must meter the `test_credits` event (summing `credits`)
 * at $0.001/credit, this replaced the old `test_result`/`units` meter.
 */
export async function ingestUsage(orgId: string, credits: number, externalId: string): Promise<void> {
  if (credits <= 0) return;
  try {
    await getPolar().events.ingest({
      events: [{ name: 'test_credits', externalCustomerId: orgId, externalId, metadata: { credits } }],
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[nijam] polar events.ingest failed for org ${orgId}: ${reason}`);
  }
}

/** Minimal shape we read off a Polar subscription payload (resilient to SDK churn). */
export interface SubscriptionPayload {
  id: string;
  status: string;
  customerId: string;
  customer?: { externalId?: string | null } | null;
  metadata?: Record<string, unknown> | null;
  /** The current Polar billing period, mirrored onto the org so Pro usage tracks the invoice. */
  currentPeriodStart?: string | Date | null;
  currentPeriodEnd?: string | Date | null;
}

export interface PolarWebhookEvent {
  type: string;
  data: unknown;
}

/**
 * Verify a Polar webhook (Standard Webhooks signature). Throws
 * `WebhookVerificationError` on a bad signature, or `BILLING_NOT_CONFIGURED`
 * (503) when the signing secret is unset.
 */
export function verifyWebhook(
  rawBody: string,
  headers: Record<string, string>,
): PolarWebhookEvent {
  const secret = process.env.POLAR_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(503, 'BILLING_NOT_CONFIGURED');
  return validateEvent(rawBody, headers, secret) as unknown as PolarWebhookEvent;
}

/** The org an event belongs to, our `orgId`, carried as the customer's external id. */
export function orgIdFromSubscription(sub: SubscriptionPayload): string | null {
  const fromCustomer = sub.customer?.externalId;
  if (fromCustomer) return fromCustomer;
  const fromMeta = sub.metadata?.orgId;
  return typeof fromMeta === 'string' ? fromMeta : null;
}

export { WebhookVerificationError };
