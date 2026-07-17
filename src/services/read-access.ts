import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { getDataDb } from '../db/data-db.js';
import { projects } from '../db/schema/index.js';
import type { Project } from '../db/schema/index.js';
import type { AppEnv } from '../lib/types.js';
import { findProjectForMember, getMembership } from './org.js';
import { keyAllowsProject } from './secret-keys.js';

/**
 * Scoping for routes behind `requireReadAccess`, which authenticates either a
 * session (sets `user`) or a secret key (sets `secretKey`). Exactly one of the
 * two is present; keys reuse the ingest authorization predicate so a key reads
 * precisely what it can write for, nothing more.
 */

/**
 * The project a read caller may access, or null → the route's own 404
 * (anti-enumeration: forbidden is indistinguishable from missing).
 */
export async function findProjectForAccessor(
  c: Context<AppEnv>,
  projectId: string,
): Promise<Project | null> {
  const key = c.get('secretKey');
  if (key) {
    // A key is org-scoped, so its data DB is the key's org (the tenant DB under BYOC).
    const dataDb = await getDataDb(key.orgId);
    const project = await dataDb.query.projects.findFirst({ where: eq(projects.id, projectId) });
    if (!project || !keyAllowsProject(key, project)) return null;
    return project;
  }
  return findProjectForMember(projectId, c.get('user').id);
}

/** Whether the read caller may access resources belonging to `project`. */
export async function accessorAllowsProject(
  c: Context<AppEnv>,
  project: Project,
): Promise<boolean> {
  const key = c.get('secretKey');
  if (key) return keyAllowsProject(key, project);
  return (await getMembership(c.get('user').id, project.orgId)) !== null;
}
