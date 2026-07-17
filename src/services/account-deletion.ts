import * as Sentry from '@sentry/node';
import { count, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgMembers, orgs, users } from '../db/schema/index.js';
import { HttpError } from '../lib/errors.js';
import { countOrgProjects } from './org.js';
import { deleteObject } from './storage.js';

/** An org that blocks deletion (caller is its only admin, but other members remain). */
export type BlockingOrg = { id: string; name: string; memberCount: number; projectCount: number };
/** An org deleted alongside the account (the caller is its only member). */
export type DeletableOrg = { id: string; name: string; projectCount: number };

export type DeletionAssessment = {
  /** True when no `blockingOrgs` remain, the account can be deleted right now. */
  canDelete: boolean;
  blockingOrgs: BlockingOrg[];
  orgsToDelete: DeletableOrg[];
};

/**
 * Work out what deleting this user's account would do to their orgs:
 *  - **orgsToDelete**, orgs whose only member is the user; these cascade-delete with
 *    the account (projects/runs included). Listed with project counts for the warning.
 *  - **blockingOrgs**, orgs where the user is the sole admin but other members remain.
 *    These must be resolved first (promote another admin, or delete the org), so they
 *    block deletion. Orgs with other admins, or where the user is a plain member, simply
 *    lose the user's membership and aren't surfaced.
 */
export async function assessDeletion(userId: string): Promise<DeletionAssessment> {
  const memberships = await db
    .select({ orgId: orgMembers.orgId, role: orgMembers.role, name: orgs.name })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(eq(orgMembers.userId, userId));

  if (memberships.length === 0) {
    return { canDelete: true, blockingOrgs: [], orgsToDelete: [] };
  }

  const orgIds = memberships.map((m) => m.orgId);

  // total + admin member counts per org, in one grouped query.
  const memberCounts = await db
    .select({
      orgId: orgMembers.orgId,
      total: count(),
      admins: count(sql`case when ${orgMembers.role} = 'admin' then 1 end`),
    })
    .from(orgMembers)
    .where(inArray(orgMembers.orgId, orgIds))
    .groupBy(orgMembers.orgId);

  // Projects can live in per-org tenant DBs under BYOC, so count each org through its
  // data DB rather than one grouped control-DB query (projectCount is display-only).
  const projectMap = new Map<string, number>();
  for (const orgId of orgIds) projectMap.set(orgId, await countOrgProjects(orgId));

  const memberMap = new Map(memberCounts.map((r) => [r.orgId, r]));

  const blockingOrgs: BlockingOrg[] = [];
  const orgsToDelete: DeletableOrg[] = [];

  for (const m of memberships) {
    const counts = memberMap.get(m.orgId);
    const memberCount = Number(counts?.total ?? 0);
    const adminCount = Number(counts?.admins ?? 0);
    const projectCount = projectMap.get(m.orgId) ?? 0;

    if (memberCount <= 1) {
      orgsToDelete.push({ id: m.orgId, name: m.name, projectCount });
    } else if (m.role === 'admin' && adminCount === 1) {
      blockingOrgs.push({ id: m.orgId, name: m.name, memberCount, projectCount });
    }
  }

  return { canDelete: blockingOrgs.length === 0, blockingOrgs, orgsToDelete };
}

/**
 * Permanently delete the user's account. Re-checks the org constraints, then in one
 * transaction deletes the solo orgs (cascading their projects/runs) and the user row
 * (cascading sessions, tokens, oauth links, TOTP secrets, and memberships). The user's
 * R2 avatar is best-effort removed afterwards, an orphaned object never blocks deletion
 * (orphaned org/project assets are deferred GC, like expired tokens).
 *
 * Throws 409 `SOLE_ORG_ADMIN` if any blocking org remains.
 */
export async function deleteAccount(userId: string): Promise<void> {
  const assessment = await assessDeletion(userId);
  if (!assessment.canDelete) {
    throw new HttpError(409, 'SOLE_ORG_ADMIN', { details: { blockingOrgs: assessment.blockingOrgs } });
  }

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new HttpError(404, 'UNAUTHORIZED');
  const avatarKey = user.avatarObjectKey;

  await db.transaction(async (tx) => {
    if (assessment.orgsToDelete.length > 0) {
      await tx.delete(orgs).where(
        inArray(
          orgs.id,
          assessment.orgsToDelete.map((o) => o.id),
        ),
      );
    }
    await tx.delete(users).where(eq(users.id, userId));
  });

  if (avatarKey) {
    try {
      await deleteObject(avatarKey);
    } catch (err) {
      console.error('[nijam] user avatar R2 cleanup failed:', err);
      Sentry.captureException(err);
    }
  }
}
