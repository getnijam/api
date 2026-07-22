import { and, count, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { getDataDb, resolveOrgForProject } from '../db/data-db.js';
import { orgs, orgMembers, projects } from '../db/schema/index.js';
import type { Org, OrgMember, Project } from '../db/schema/index.js';
import { HttpError } from '../lib/errors.js';
import { MAX_ORGS_PER_USER } from '../lib/plans.js';

export interface CreateOrgInput {
  name: string;
  description?: string | null;
  website?: string | null;
  contactEmail?: string | null;
}

export type OrgRole = 'admin' | 'member';

/** Membership row for (userId, orgId), or null. */
export async function getMembership(userId: string, orgId: string): Promise<OrgMember | null> {
  const m = await db.query.orgMembers.findFirst({
    where: and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)),
  });
  return m ?? null;
}

/** Membership row, or throw 404 (not-a-member is indistinguishable from missing). */
export async function assertOrgMember(userId: string, orgId: string): Promise<OrgMember> {
  const m = await getMembership(userId, orgId);
  if (!m) throw new HttpError(404, 'ORG_NOT_FOUND');
  return m;
}

/**
 * Membership row for an **admin** of the org, else throw. Non-members get 404
 * (anti-enumeration, same as `assertOrgMember`); members who aren't admins get 403.
 */
export async function assertOrgAdmin(userId: string, orgId: string): Promise<OrgMember> {
  const m = await assertOrgMember(userId, orgId); // 404 if not a member
  if (m.role !== 'admin') throw new HttpError(403, 'FORBIDDEN');
  return m;
}

/**
 * Throw 402 unless the org is on Pro. SSO is a Pro-only feature; this gate is
 * **always enforced** (independent of `BILLING_ENFORCED`) and re-checked on every
 * login, not just at config time, a Pro org that downgrades loses SSO immediately.
 * Keyed purely on `plan`: a past-due/canceled org can't ingest anyway.
 */
export function assertOrgPro(org: Org): void {
  if (org.plan !== 'pro') throw new HttpError(402, 'SSO_REQUIRES_PRO');
}

/** How many admins an org has, used to protect against removing/demoting the last one. */
export async function countAdmins(orgId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(orgMembers)
    .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.role, 'admin')));
  return Number(row?.n ?? 0);
}

/** Orgs the user belongs to with the user's role in each, newest first. */
export async function listUserOrgs(userId: string): Promise<Array<{ org: Org; role: OrgRole }>> {
  const rows = await db
    .select({ org: orgs, role: orgMembers.role })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(eq(orgMembers.userId, userId))
    .orderBy(desc(orgs.createdAt));
  return rows.map((r) => ({ org: r.org, role: r.role }));
}

export type UserOrgMembership = {
  id: string;
  name: string;
  role: OrgRole;
  memberCount: number;
  /** True when the user is the only admin, they must transfer/delete before leaving. */
  isSoleAdmin: boolean;
};

/** The user's org memberships with per-org member count + sole-admin status (newest first). */
export async function listUserOrgMemberships(userId: string): Promise<UserOrgMembership[]> {
  const memberships = await db
    .select({ orgId: orgMembers.orgId, role: orgMembers.role, name: orgs.name, createdAt: orgs.createdAt })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(eq(orgMembers.userId, userId))
    .orderBy(desc(orgs.createdAt));

  const result: UserOrgMembership[] = [];
  for (const m of memberships) {
    const [counts] = await db
      .select({
        total: count(),
        admins: count(sql`case when ${orgMembers.role} = 'admin' then 1 end`),
      })
      .from(orgMembers)
      .where(eq(orgMembers.orgId, m.orgId));
    const memberCount = Number(counts?.total ?? 0);
    const adminCount = Number(counts?.admins ?? 0);
    result.push({
      id: m.orgId,
      name: m.name,
      role: m.role,
      memberCount,
      isSoleAdmin: m.role === 'admin' && adminCount <= 1,
    });
  }
  return result;
}

/**
 * The caller leaves an org (removes their own membership). Blocked with LAST_ADMIN if
 * they're the only admin, they must promote another admin or delete the org first.
 */
export async function leaveOrg(orgId: string, userId: string): Promise<void> {
  const membership = await getMembership(userId, orgId);
  if (!membership) throw new HttpError(404, 'ORG_NOT_FOUND');
  if (membership.role === 'admin' && (await countAdmins(orgId)) <= 1) {
    throw new HttpError(400, 'LAST_ADMIN');
  }
  await db.delete(orgMembers).where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, userId)));
}

/** Number of projects in an org, gates org deletion (must be empty first). */
export async function countOrgProjects(orgId: string): Promise<number> {
  // Projects live in the org's data DB (the tenant DB under BYOC).
  const dataDb = await getDataDb(orgId);
  const [row] = await dataDb.select({ n: count() }).from(projects).where(eq(projects.orgId, orgId));
  return Number(row?.n ?? 0);
}

/** Number of orgs this user has created, the per-user creation cap counts these. */
export async function countOrgsCreatedBy(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(orgs)
    .where(eq(orgs.createdByUserId, userId));
  return Number(row?.n ?? 0);
}

/**
 * Create an org and add the creator as its first member, atomically. Rejects
 * with 403 once the account has created `MAX_ORGS_PER_USER` orgs (anti-abuse;
 * always enforced, independent of `BILLING_ENFORCED`).
 */
export async function createOrg(
  userId: string,
  input: CreateOrgInput,
  creatorEmail: string,
): Promise<Org> {
  const created = await countOrgsCreatedBy(userId);
  if (created >= MAX_ORGS_PER_USER) throw new HttpError(403, 'ORG_LIMIT_REACHED');

  return db.transaction(async (tx) => {
    const [org] = await tx
      .insert(orgs)
      .values({
        name: input.name,
        description: input.description ?? null,
        website: input.website ?? null,
        contactEmail: input.contactEmail ?? null,
        // Default the Pro billing contact to the creator; an admin can change it, and
        // checkout sub-addresses it if another org already uses the same address.
        billingEmail: creatorEmail,
        createdByUserId: userId,
      })
      .returning();
    await tx.insert(orgMembers).values({ orgId: org!.id, userId, role: 'admin' });
    return org!;
  });
}

/** The org, if the user is a member; else throw 404. */
export async function getOrgForMember(orgId: string, userId: string): Promise<Org> {
  await assertOrgMember(userId, orgId);
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  return org;
}

/** The org plus the caller's role, if a member; else 404. */
export async function getOrgForMemberWithRole(
  orgId: string,
  userId: string,
): Promise<{ org: Org; role: OrgRole }> {
  const m = await assertOrgMember(userId, orgId);
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
  if (!org) throw new HttpError(404, 'ORG_NOT_FOUND');
  return { org, role: m.role };
}

/** A project the user can access (member of its org), or null → 404 at the route. */
export async function findProjectForMember(
  projectId: string,
  userId: string,
): Promise<Project | null> {
  // Resolve the owning org from the control-side routing stub, gate on membership, then
  // load the rich project row from the org's data DB (the tenant DB under BYOC).
  const orgId = await resolveOrgForProject(projectId);
  if (!orgId) return null;
  const m = await getMembership(userId, orgId);
  if (!m) return null;
  const dataDb = await getDataDb(orgId);
  const project = await dataDb.query.projects.findFirst({ where: eq(projects.id, projectId) });
  return project ?? null;
}
