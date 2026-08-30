import { createRoute } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import { ApiErrorSchema } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/require-auth.js';
import { feedbackLimit } from '../../middleware/rate-limit.js';
import { createFeedback } from '../../services/feedback.js';
import type { AppEnv } from '../../lib/types.js';
import { CreateFeedbackBody, FeedbackResponse } from './schemas.js';

const createFeedbackRoute = createRoute({
  method: 'post',
  path: '/v1/feedback',
  operationId: 'createFeedback',
  tags: ['feedback'],
  summary: 'Send product feedback from inside the dashboard',
  middleware: [feedbackLimit, requireAuth] as const,
  request: {
    body: { content: { 'application/json': { schema: CreateFeedbackBody } } },
  },
  responses: {
    201: {
      content: { 'application/json': { schema: FeedbackResponse } },
      description: 'Feedback recorded',
    },
    400: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Invalid feedback',
    },
    401: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Not authenticated',
    },
    429: {
      content: { 'application/json': { schema: ApiErrorSchema } },
      description: 'Too many submissions',
    },
  },
});

export function registerCreateFeedback(app: OpenAPIHono<AppEnv>): void {
  app.openapi(createFeedbackRoute, async (c) => {
    const body = c.req.valid('json');
    const user = c.get('user');

    const row = await createFeedback(user, {
      kind: body.kind,
      message: body.message,
      orgId: body.orgId ?? null,
      context: body.context,
      screenshot: body.screenshot,
      screenshotDeclined: body.screenshotDeclined,
      userAgent: c.req.header('user-agent') ?? null,
    });

    // Ids only, per the no-PII-in-logs rule. `hasScreenshot` is the one field worth
    // having here: it is how we tell a broken capture path from people opting out.
    c.get('log').info(
      {
        event: 'feedback.created',
        feedbackId: row.id,
        userId: user.id,
        kind: row.kind,
        hasScreenshot: Boolean(row.screenshotKey),
      },
      'feedback received',
    );

    return c.json({ id: row.id, createdAt: row.createdAt.toISOString() }, 201);
  });
}
