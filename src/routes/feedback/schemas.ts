import { z } from '@hono/zod-openapi';

// 2 MB of decoded image. The client already downscales and re-encodes below this, so
// hitting the cap means something went wrong client-side rather than a legitimately
// large screenshot; base64 inflates by 4/3, hence the char budget.
const MAX_SCREENSHOT_BASE64_CHARS = 2_800_000;

/**
 * Where the reporter was standing. Every field is optional: a note from a page we
 * failed to read context off is still worth having, and a validation error on a
 * telemetry field would be an absurd reason to reject someone's bug report.
 */
export const FeedbackContextBody = z
  .object({
    path: z.string().max(500).optional(),
    projectId: z.string().uuid().optional(),
    runId: z.string().uuid().optional(),
    viewport: z.object({ width: z.number().int(), height: z.number().int() }).optional(),
    theme: z.string().max(20).optional(),
  })
  .openapi('FeedbackContextBody');

export const CreateFeedbackBody = z
  .object({
    kind: z.enum(['bug', 'idea', 'other']),
    message: z.string().min(1).max(4000),
    /** The org the reporter was viewing, when they were inside one. */
    orgId: z.string().uuid().optional(),
    context: FeedbackContextBody.default({}),
    /** Base64 WebP of the viewport, captured before the feedback dialog opened. */
    screenshot: z.string().max(MAX_SCREENSHOT_BASE64_CHARS).nullish(),
    /**
     * True when the reporter deliberately removed the screenshot, which is a different
     * fact from a capture that failed. Both arrive with `screenshot` null.
     */
    screenshotDeclined: z.boolean().default(false),
  })
  .openapi('CreateFeedbackBody');

export const FeedbackResponse = z
  .object({
    id: z.string().uuid(),
    createdAt: z.string().datetime(),
  })
  .openapi('FeedbackResponse');
