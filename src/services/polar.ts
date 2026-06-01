import { Polar } from '@polar-sh/sdk';
import { validateEvent, WebhookVerificationError } from '@polar-sh/sdk/webhooks';
import { HttpError } from '../lib/errors.js';

// Lazy, memoized client — importing this file has no side effects, so the server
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
 * Hosted checkout URL to upgrade an org to Pro. We key the Polar customer by our
 * `orgId` (`externalCustomerId`), so Polar creates/links exactly one customer per
 * org with no pre-provisioning, and webhooks come back tagged with it.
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

/** Hosted customer-portal URL (manage card, invoices, cancel). Pro orgs only. */
export async function createPortalUrl(orgId: string): Promise<string> {
  const session = await getPolar().customerSessions.create({ externalCustomerId: orgId });
  return session.customerPortalUrl;
}

/** Minimal shape we read off a Polar subscription payload (resilient to SDK churn). */
export interface SubscriptionPayload {
  id: string;
  status: string;
  customerId: string;
  customer?: { externalId?: string | null } | null;
  metadata?: Record<string, unknown> | null;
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

/** The org an event belongs to — our `orgId`, carried as the customer's external id. */
export function orgIdFromSubscription(sub: SubscriptionPayload): string | null {
  const fromCustomer = sub.customer?.externalId;
  if (fromCustomer) return fromCustomer;
  const fromMeta = sub.metadata?.orgId;
  return typeof fromMeta === 'string' ? fromMeta : null;
}

export { WebhookVerificationError };
