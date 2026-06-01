import { and, count, desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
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

/** Orgs the user belongs to, newest first. */
export async function listUserOrgs(userId: string): Promise<Org[]> {
  const rows = await db
    .select({ org: orgs })
    .from(orgMembers)
    .innerJoin(orgs, eq(orgs.id, orgMembers.orgId))
    .where(eq(orgMembers.userId, userId))
    .orderBy(desc(orgs.createdAt));
  return rows.map((r) => r.org);
}

/** Number of orgs this user has created — the per-user creation cap counts these. */
export async function countOrgsCreatedBy(userId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(orgs)
    .where(eq(orgs.createdByUserId, userId));
  return Number(row?.n ?? 0);
}

/**
 * Create an org and add the creator as its first member — atomically. Rejects
 * with 403 once the account has created `MAX_ORGS_PER_USER` orgs (anti-abuse;
 * always enforced, independent of `BILLING_ENFORCED`).
 */
export async function createOrg(userId: string, input: CreateOrgInput): Promise<Org> {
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
        createdByUserId: userId,
      })
      .returning();
    await tx.insert(orgMembers).values({ orgId: org!.id, userId });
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

/** A project the user can access (member of its org), or null → 404 at the route. */
export async function findProjectForMember(
  projectId: string,
  userId: string,
): Promise<Project | null> {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId) });
  if (!project) return null;
  const m = await getMembership(userId, project.orgId);
  return m ? project : null;
}
