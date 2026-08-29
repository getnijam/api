import { eq, sql } from 'drizzle-orm';
import { getDataDb } from '../../../db/data-db.js';
import { gitlabConnections } from '../../../db/schema/index.js';
import { decryptSecret, encryptSecret } from '../../../lib/crypto.js';
import { HttpError } from '../../../lib/errors.js';
import { refreshTokens } from './oauth.js';

/**
 * Runs a GitLab call with a live access token, refreshing on 401.
 *
 * There is deliberately no stored expiry (plans/GITLAB_PLAN.md #4): `timestamp` here
 * is TZ-naive, so a stored expiry read from a different process TZ is silently wrong.
 * A 401 is unambiguous and needs no clock.
 *
 * The hazard this function exists to handle is **refresh-token rotation**: GitLab
 * invalidates the old pair on every refresh, so two shards finalizing at once would
 * race, and the loser would hold a dead token and flip the connection to `error`. The
 * refresh therefore happens under `SELECT … FOR UPDATE` on the connection row, and
 * re-reads it after acquiring the lock: if another request already refreshed, we just
 * retry with its token instead of burning ours.
 */
export class GitlabUnauthorized extends Error {
  constructor() {
    super('GitLab returned 401');
    this.name = 'GitlabUnauthorized';
  }
}

export async function withGitlabToken<T>(
  orgId: string,
  fn: (accessToken: string) => Promise<T>,
): Promise<T> {
  const dataDb = await getDataDb(orgId);
  const connection = await dataDb.query.gitlabConnections.findFirst({
    where: eq(gitlabConnections.orgId, orgId),
  });
  if (!connection) throw new HttpError(409, 'GITLAB_NOT_CONNECTED');

  try {
    return await fn(decryptSecret(connection.accessTokenEncrypted));
  } catch (err) {
    if (!(err instanceof GitlabUnauthorized)) throw err;
    const fresh = await refreshUnderLock(orgId, connection.accessTokenEncrypted);
    return fn(fresh);
  }
}

/**
 * Serialize the refresh across concurrent dispatches. Returns the access token to
 * retry with, which may be one another request just minted.
 */
async function refreshUnderLock(orgId: string, staleAccessBlob: string): Promise<string> {
  const dataDb = await getDataDb(orgId);
  return dataDb.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(gitlabConnections)
      .where(eq(gitlabConnections.orgId, orgId))
      .for('update');
    if (!locked) throw new HttpError(409, 'GITLAB_NOT_CONNECTED');

    // Someone else refreshed while we waited for the lock: their token is live, ours
    // is the one that 401'd. Use theirs rather than rotating again.
    if (locked.accessTokenEncrypted !== staleAccessBlob) {
      return decryptSecret(locked.accessTokenEncrypted);
    }

    const tokens = await refreshTokens(decryptSecret(locked.refreshTokenEncrypted));
    await tx
      .update(gitlabConnections)
      .set({
        accessTokenEncrypted: encryptSecret(tokens.accessToken),
        refreshTokenEncrypted: encryptSecret(tokens.refreshToken),
        updatedAt: sql`now()`,
      })
      .where(eq(gitlabConnections.orgId, orgId));
    return tokens.accessToken;
  });
}
