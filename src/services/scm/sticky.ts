import { and, desc, eq, isNotNull, ne } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { Db } from '../../db/client.js';
import { runs } from '../../db/schema/index.js';

/**
 * The comment/note we should edit instead of posting a new one: the most recent
 * PRIOR run's stored id for this (project, PR/MR). Provider-independent apart from
 * which column holds the id (`runs.githubCommentId` / `runs.gitlabNoteId`), so the
 * caller passes it.
 */
export async function stickyCommentId(
  dataDb: Db,
  column: PgColumn,
  projectId: string,
  prNumber: number,
  currentRunId: string,
): Promise<string | null> {
  const [row] = await dataDb
    .select({ id: column })
    .from(runs)
    .where(
      and(
        eq(runs.projectId, projectId),
        eq(runs.prNumber, prNumber),
        isNotNull(column),
        ne(runs.id, currentRunId),
      ),
    )
    .orderBy(desc(runs.createdAt))
    .limit(1);
  return (row?.id as string | null | undefined) ?? null;
}
