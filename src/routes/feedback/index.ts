import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerCreateFeedback } from './create-feedback.js';

/** In-product feedback. One write route; the Slack/email notification is the inbox. */
export function registerFeedbackRoutes(app: OpenAPIHono<AppEnv>): void {
  registerCreateFeedback(app);
}
