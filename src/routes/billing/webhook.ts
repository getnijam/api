import type { OpenAPIHono } from '@hono/zod-openapi';
import { apiError } from '../../lib/errors.js';
import type { AppEnv } from '../../lib/types.js';
import {
  verifyWebhook,
  WebhookVerificationError,
  orgIdFromSubscription,
  type PolarWebhookEvent,
  type SubscriptionPayload,
} from '../../services/polar.js';
import { updateOrgBilling } from '../../services/billing.js';

// Statuses that keep the org on Pro. `canceled` is cancel-at-period-end — the
// subscription is still active until Polar emits `subscription.revoked`.
const PRO_STATUSES = new Set(['active', 'trialing', 'past_due', 'canceled']);

/** Coerce a Polar period value (ISO string or Date) to a Date, or null. */
const toDate = (v: string | Date | null | undefined): Date | null => (v ? new Date(v) : null);

export function registerBillingWebhook(app: OpenAPIHono<AppEnv>): void {
  // Raw body + Standard Webhooks signature. Kept off the OpenAPI spec (the FE
  // never calls it) and out of auth — Polar authenticates via the signature.
  app.post('/v1/billing/webhook', async (c) => {
    const raw = await c.req.text();
    const headers = c.req.header(); // all request headers, lowercased keys

    let event: PolarWebhookEvent;
    try {
      event = verifyWebhook(raw, headers);
    } catch (err) {
      if (err instanceof WebhookVerificationError) {
        return c.json(apiError('UNAUTHORIZED'), 403);
      }
      throw err; // not-configured (503) etc. → global handler
    }

    // Keep the org's plan/status in sync with its subscription. Webhooks carry
    // absolute state, so this is idempotent and order-tolerant.
    if (event.type.startsWith('subscription.')) {
      const sub = event.data as SubscriptionPayload;
      const orgId = orgIdFromSubscription(sub);
      if (orgId) {
        if (event.type === 'subscription.revoked') {
          await updateOrgBilling(orgId, {
            plan: 'free',
            billingStatus: 'revoked',
            polarSubscriptionId: null,
            // Drop the Pro billing window → usage reverts to the anniversary cycle.
            billingCycleStart: null,
            billingCycleEnd: null,
          });
          c.get('log').info(
            { event: 'billing.subscription.updated', orgId, status: 'revoked' },
            'billing subscription revoked',
          );
          c.get('log').info(
            { event: 'billing.plan.changed', orgId, plan: 'free' },
            'billing plan changed',
          );
        } else {
          const plan = PRO_STATUSES.has(sub.status) ? 'pro' : 'free';
          await updateOrgBilling(orgId, {
            plan,
            billingStatus: sub.status,
            polarCustomerId: sub.customerId,
            polarSubscriptionId: sub.id,
            // Mirror the Polar billing period so Pro usage + reset track the invoice.
            billingCycleStart: toDate(sub.currentPeriodStart),
            billingCycleEnd: toDate(sub.currentPeriodEnd),
          });
          c.get('log').info(
            { event: 'billing.subscription.updated', orgId, status: sub.status },
            'billing subscription updated',
          );
          c.get('log').info(
            { event: 'billing.plan.changed', orgId, plan },
            'billing plan changed',
          );
        }
      }
    } else {
      c.get('log').debug({ event: 'billing.webhook.ignored', type: event.type }, 'billing webhook ignored');
    }

    // Always 2xx for a verified event (even unhandled types) so Polar stops retrying.
    return c.json({ received: true }, 200);
  });
}
