import { z } from '@hono/zod-openapi';

/**
 * Impersonation is started by **user id only**. There is deliberately no lookup by
 * email and no user search endpoint: requiring a uuid pulled from the database is the
 * friction that keeps impersonation a considered act rather than something startable
 * from memory or straight off a support ticket.
 */
export const StartImpersonationBody = z
  .object({
    userId: z.string().uuid(),
    /** Optional note recorded on the audit row (e.g. the ticket being debugged). */
    reason: z.string().max(200).optional(),
  })
  .openapi('StartImpersonationBody');
