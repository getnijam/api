import { randomUUID, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/client.js';
import {
  users,
  emailVerificationTokens,
  passwordResetTokens,
  orgs,
  orgMembers,
  projects,
  secretKeys,
  runs,
  testExecutions,
} from '../../db/schema/index.js';
import { generateToken, hashToken } from '../../lib/crypto.js';
import { keyAllowsProject } from '../../services/secret-keys.js';
import type { Project, SecretKey } from '../../db/schema/index.js';

// Service-check harness for the Better Stack status page. Each check synthetically
// exercises a subsystem's real end-to-end data path (DB writes/reads + the real
// crypto) inside a SINGLE transaction that is ALWAYS rolled back — so nothing the
// check creates is ever persisted, and no email/R2/Polar side effects fire. A check
// passes only if every step succeeds; the rollback runs whether it passes or fails.

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type StepResult = {
  name: string;
  ok: boolean;
  durationMs: number;
  error?: string;
};
export type ServiceCheckResult = {
  service: string;
  ok: boolean;
  durationMs: number;
  steps: StepResult[];
};

/** A single synthetic operation in a check. Receives the (to-be-rolled-back) tx. */
type Step = { name: string; run: (tx: Tx) => Promise<void> };

// Thrown at the end of a check to force the transaction to roll back. Distinct from
// a real failure so the outer catch can tell "intentional rollback" from "DB broke".
class RollbackSignal extends Error {}

/**
 * Run an ordered list of synthetic steps inside one transaction that is always
 * rolled back. Stops at the first failing step (a failed statement aborts the whole
 * Postgres transaction anyway) and records which step failed and why.
 */
async function runRolledBackCheck(
  service: string,
  steps: Step[],
): Promise<ServiceCheckResult> {
  const stepResults: StepResult[] = [];
  const startedAt = performance.now();

  try {
    await db.transaction(async (tx) => {
      for (const step of steps) {
        const s = performance.now();
        try {
          await step.run(tx);
        } catch (err) {
          stepResults.push({
            name: step.name,
            ok: false,
            durationMs: elapsed(s),
            error: message(err),
          });
          throw new RollbackSignal(); // abort the remaining steps + roll back
        }
        stepResults.push({ name: step.name, ok: true, durationMs: elapsed(s) });
      }
      // Every step passed — roll back so the synthetic rows never persist.
      throw new RollbackSignal();
    });
  } catch (err) {
    // RollbackSignal is the expected, intentional rollback. Anything else means the
    // transaction itself failed (e.g. the database is unreachable).
    if (!(err instanceof RollbackSignal)) {
      stepResults.push({
        name: 'open database transaction',
        ok: false,
        durationMs: 0,
        error: message(err),
      });
    }
  }

  return {
    service,
    ok: stepResults.length > 0 && stepResults.every((r) => r.ok),
    durationMs: elapsed(startedAt),
    steps: stepResults,
  };
}

/**
 * Auth — registration, login, and password-reset data + crypto path: hash a
 * password (argon2id), create the user, read it back and verify the hash, then
 * issue the email-verification and password-reset tokens (sha256-hashed).
 */
export function authCheck(): Promise<ServiceCheckResult> {
  const email = syntheticEmail('auth');
  const password = generateToken(24); // a strong, random throwaway password
  const ctx: { passwordHash?: string; userId?: string } = {};

  return runRolledBackCheck('auth', [
    {
      name: 'hash password (argon2id)',
      run: async () => {
        ctx.passwordHash = await hash(password);
      },
    },
    {
      name: 'create user (register)',
      run: async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            email,
            passwordHash: ctx.passwordHash!,
            name: 'Status Check',
          })
          .returning();
        ctx.userId = user!.id;
      },
    },
    {
      name: 'read back + verify password (login)',
      run: async (tx) => {
        const [user] = await tx
          .select()
          .from(users)
          .where(eq(users.id, ctx.userId!))
          .limit(1);
        if (!user?.passwordHash) throw new Error('user not found after insert');
        if (!(await verify(user.passwordHash, password)))
          throw new Error('password did not verify');
      },
    },
    {
      name: 'issue email-verification token',
      run: async (tx) => {
        await tx.insert(emailVerificationTokens).values({
          userId: ctx.userId!,
          tokenHash: hashToken(generateToken()),
          expiresAt: hoursFromNow(24),
        });
      },
    },
    {
      name: 'issue password-reset token (reset-pass)',
      run: async (tx) => {
        await tx.insert(passwordResetTokens).values({
          userId: ctx.userId!,
          tokenHash: hashToken(generateToken()),
          expiresAt: hoursFromNow(1),
        });
      },
    },
  ]);
}

/**
 * Ingest — the CI upload path: an org + project, a hashed ingest secret key
 * (`nij_sk_…`), a run, and a test execution, then read the execution back. Mirrors
 * what `POST /v1/runs` and `…/executions` write.
 */
export function ingestCheck(): Promise<ServiceCheckResult> {
  const ctx: { orgId?: string; projectId?: string; runId?: string } = {};

  return runRolledBackCheck('ingest', [
    {
      name: 'create org',
      run: async (tx) => {
        const [org] = await tx
          .insert(orgs)
          .values({ name: 'Status Check Org' })
          .returning();
        ctx.orgId = org!.id;
      },
    },
    {
      name: 'create project',
      run: async (tx) => {
        const [project] = await tx
          .insert(projects)
          .values({
            orgId: ctx.orgId!,
            name: 'Status Check Project',
            testFramework: 'playwright',
          })
          .returning();
        ctx.projectId = project!.id;
      },
    },
    {
      name: 'mint ingest secret key',
      run: async (tx) => {
        const raw = `nij_sk_${generateToken()}`;
        await tx.insert(secretKeys).values({
          orgId: ctx.orgId!,
          projectId: ctx.projectId!,
          scope: 'project',
          kind: 'ingest',
          name: 'Status Check Key',
          tokenHash: hashToken(raw),
          prefix: 'nij_sk_',
          last4: raw.slice(-4),
        });
      },
    },
    {
      name: 'create run (POST /v1/runs)',
      run: async (tx) => {
        const [run] = await tx
          .insert(runs)
          .values({
            projectId: ctx.projectId!,
            status: 'running',
            startedAt: new Date(),
          })
          .returning();
        ctx.runId = run!.id;
      },
    },
    {
      name: 'ingest test execution',
      run: async (tx) => {
        await tx.insert(testExecutions).values({
          id: randomUUID(),
          runId: ctx.runId!,
          testId: 'status-check',
          title: 'status check',
          titlePath: ['status check'],
          file: 'status.spec.ts',
          status: 'passed',
          durationMs: 1,
          retry: 0,
          startedAt: new Date(),
        });
      },
    },
    {
      name: 'read back execution',
      run: async (tx) => {
        const rows = await tx
          .select()
          .from(testExecutions)
          .where(eq(testExecutions.runId, ctx.runId!));
        if (rows.length !== 1)
          throw new Error(`expected 1 execution, found ${rows.length}`);
      },
    },
  ]);
}

/**
 * MCP — the read path the MCP server / read integrations use: seed an org, project,
 * run, and execution, mint an org-scoped read key (`nij_rk_…`), then resolve that key
 * by token hash the way `requireReadAccess` does, authorize it against the project
 * (`keyAllowsProject`), and run a representative read query (list the project's runs).
 */
export function mcpCheck(): Promise<ServiceCheckResult> {
  const ctx: {
    orgId?: string;
    project?: Project;
    runId?: string;
    readKeyRaw?: string;
  } = {};

  return runRolledBackCheck('mcp', [
    {
      name: 'seed org + project',
      run: async (tx) => {
        const [org] = await tx
          .insert(orgs)
          .values({ name: 'Status Check Org' })
          .returning();
        ctx.orgId = org!.id;
        const [project] = await tx
          .insert(projects)
          .values({
            orgId: org!.id,
            name: 'Status Check Project',
            testFramework: 'playwright',
          })
          .returning();
        ctx.project = project!;
      },
    },
    {
      name: 'seed run + execution to read',
      run: async (tx) => {
        const [run] = await tx
          .insert(runs)
          .values({
            projectId: ctx.project!.id,
            status: 'passed',
            startedAt: new Date(),
          })
          .returning();
        ctx.runId = run!.id;
        await tx.insert(testExecutions).values({
          id: randomUUID(),
          runId: run!.id,
          testId: 'status-check',
          title: 'status check',
          titlePath: ['status check'],
          file: 'status.spec.ts',
          status: 'passed',
          durationMs: 1,
          retry: 0,
          startedAt: new Date(),
        });
      },
    },
    {
      name: 'mint read key (nij_rk_)',
      run: async (tx) => {
        // Read keys are always org-scoped (creation rejects project scope).
        const raw = `nij_rk_${generateToken()}`;
        ctx.readKeyRaw = raw;
        await tx.insert(secretKeys).values({
          orgId: ctx.orgId!,
          scope: 'org',
          kind: 'read',
          name: 'Status Check Read Key',
          tokenHash: hashToken(raw),
          prefix: 'nij_rk_',
          last4: raw.slice(-4),
        });
      },
    },
    {
      name: 'resolve + authorize read key (requireReadAccess)',
      run: async (tx) => {
        const [key] = await tx
          .select()
          .from(secretKeys)
          .where(eq(secretKeys.tokenHash, hashToken(ctx.readKeyRaw!)))
          .limit(1);
        if (!key) throw new Error('read key not found by token hash');
        if (key.kind !== 'read')
          throw new Error(`expected kind 'read', got '${key.kind}'`);
        if (!keyAllowsProject(key as SecretKey, ctx.project!)) {
          throw new Error('read key does not authorize its own project');
        }
      },
    },
    {
      name: 'read project runs (MCP list_runs)',
      run: async (tx) => {
        const rows = await tx
          .select()
          .from(runs)
          .where(eq(runs.projectId, ctx.project!.id));
        if (rows.length !== 1)
          throw new Error(`expected 1 run, found ${rows.length}`);
      },
    },
  ]);
}

/**
 * User management — adding and removing org members: create an org with an admin,
 * add a second member, verify the membership, then remove them and verify the
 * removal. Mirrors the invite-accept / remove-member write path.
 */
export function userManagementCheck(): Promise<ServiceCheckResult> {
  const ctx: { orgId?: string; memberId?: string } = {};

  return runRolledBackCheck('user-management', [
    {
      name: 'create org + admin member',
      run: async (tx) => {
        const [admin] = await tx
          .insert(users)
          .values({ email: syntheticEmail('um-admin'), name: 'Status Admin' })
          .returning();
        const [org] = await tx
          .insert(orgs)
          .values({ name: 'Status Check Org', createdByUserId: admin!.id })
          .returning();
        ctx.orgId = org!.id;
        await tx
          .insert(orgMembers)
          .values({ orgId: org!.id, userId: admin!.id, role: 'admin' });
      },
    },
    {
      name: 'add member',
      run: async (tx) => {
        const [member] = await tx
          .insert(users)
          .values({ email: syntheticEmail('um-member'), name: 'Status Member' })
          .returning();
        ctx.memberId = member!.id;
        await tx
          .insert(orgMembers)
          .values({ orgId: ctx.orgId!, userId: member!.id, role: 'member' });
      },
    },
    {
      name: 'verify membership',
      run: async (tx) => {
        const rows = await tx
          .select()
          .from(orgMembers)
          .where(eq(orgMembers.orgId, ctx.orgId!));
        if (rows.length !== 2)
          throw new Error(`expected 2 members, found ${rows.length}`);
      },
    },
    {
      name: 'remove member',
      run: async (tx) => {
        await tx
          .delete(orgMembers)
          .where(
            and(
              eq(orgMembers.orgId, ctx.orgId!),
              eq(orgMembers.userId, ctx.memberId!),
            ),
          );
        const rows = await tx
          .select()
          .from(orgMembers)
          .where(eq(orgMembers.orgId, ctx.orgId!));
        if (rows.length !== 1)
          throw new Error(
            `expected 1 member after removal, found ${rows.length}`,
          );
      },
    },
  ]);
}

// A clearly-synthetic, non-deliverable address. The `.invalid` TLD is reserved and
// can never resolve, and the random suffix avoids the unique-email constraint even
// under concurrent checks. (Rolled back regardless, so this never persists.)
function syntheticEmail(tag: string): string {
  return `status-check+${tag}-${generateToken(8)}@status.nijam.invalid`;
}

function hoursFromNow(hours: number): Date {
  return new Date(Date.now() + hours * 60 * 60 * 1000);
}

function elapsed(start: number): number {
  return Math.round(performance.now() - start);
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Timing-safe string comparison for the status-check bearer token. */
export function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
