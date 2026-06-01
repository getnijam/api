import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerBillingWebhook } from './webhook.js';

export function registerBillingRoutes(app: OpenAPIHono<AppEnv>): void {
  registerBillingWebhook(app);
}
