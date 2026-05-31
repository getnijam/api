import { createMiddleware } from 'hono/factory';
import { getCookie, deleteCookie } from 'hono/cookie';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { sessions } from '../db/schema/index.js';
import { hashToken } from '../lib/crypto.js';
import { apiError } from '../lib/errors.js';
import { SESSION_COOKIE } from '../lib/cookies.js';
import type { AppEnv } from '../lib/types.js';

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const raw = getCookie(c, SESSION_COOKIE);
  if (!raw) {
    return c.json(apiError('UNAUTHORIZED'), 401);
  }

  const tokenHash = hashToken(raw);
  const session = await db.query.sessions.findFirst({
    where: eq(sessions.tokenHash, tokenHash),
    with: { user: true },
  });

  if (!session) {
    return c.json(apiError('UNAUTHORIZED'), 401);
  }

  if (session.expiresAt < new Date()) {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json(apiError('SESSION_EXPIRED'), 401);
  }

  c.set('user', session.user);
  c.set('session', session);
  await next();
});
