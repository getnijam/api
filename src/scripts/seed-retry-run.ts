import '../lib/load-env.js';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import {
  orgMembers,
  projects,
  runs,
  testExecutions,
  users,
} from '../db/schema/index.js';
import type { TestExecution } from '../db/schema/index.js';

// One-off: seed a clubbed CI run (two attempts) that shows a "retried success" in the
// UI, i.e. tests that FAILED on attempt 1 and PASSED on a re-run-failed-only attempt 2.
// The read-side rollup (services/run-group.ts) marks those tests `recovered`, so the run
// gets a "2 attempts" badge, a flaky rolled-up status, and the AttemptSwitcher.
//
// Usage:
//   npx tsx src/scripts/seed-retry-run.ts [projectId]
// With no projectId it targets the first project of the first org the seed user
// (SEED_USER_EMAIL, the address of an account on this instance) belongs to, creating a
// demo project if that org has none.

const seedEmail = (process.env.SEED_USER_EMAIL ?? '').trim().toLowerCase();
const projectIdArg = process.argv[2];

async function resolveProject(): Promise<{ id: string; orgId: string; name: string }> {
  if (projectIdArg) {
    const p = await db.query.projects.findFirst({ where: eq(projects.id, projectIdArg) });
    if (!p) {
      console.error(`No project with id ${projectIdArg}`);
      process.exit(1);
    }
    return { id: p.id, orgId: p.orgId, name: p.name };
  }

  if (!seedEmail) {
    console.error('Set SEED_USER_EMAIL to the address of an account on this instance, or pass a projectId.');
    process.exit(1);
  }
  const user = await db.query.users.findFirst({ where: eq(users.email, seedEmail) });
  if (!user) {
    console.error(`No user ${seedEmail}. Pass a projectId: npx tsx src/scripts/seed-retry-run.ts <projectId>`);
    process.exit(1);
  }
  const membership = await db.query.orgMembers.findFirst({ where: eq(orgMembers.userId, user.id) });
  if (!membership) {
    console.error(`User ${seedEmail} is not a member of any org. Create an org first, or pass a projectId.`);
    process.exit(1);
  }
  const existing = await db.query.projects.findFirst({ where: eq(projects.orgId, membership.orgId) });
  if (existing) return { id: existing.id, orgId: existing.orgId, name: existing.name };

  const [created] = await db
    .insert(projects)
    .values({ orgId: membership.orgId, name: 'Retry Demo', testFramework: 'playwright' })
    .returning();
  console.log(`Created demo project "${created!.name}" (${created!.id})`);
  return { id: created!.id, orgId: created!.orgId, name: created!.name };
}

const SPEC_FILE = 'tests/checkout.spec.ts';
const PROJECT_NAME = 'chromium';

// The logical tests. `fail: true` ones fail on attempt 1 and are the subset the
// re-run retries (and passes) on attempt 2.
const TESTS = [
  { id: 'checkout-adds-item', title: 'adds item to cart', line: 12, fail: false },
  { id: 'checkout-applies-coupon', title: 'applies discount coupon', line: 28, fail: false },
  { id: 'checkout-completes-payment', title: 'completes card payment', line: 41, fail: true },
  { id: 'checkout-shows-receipt', title: 'renders the receipt page', line: 63, fail: true },
  { id: 'checkout-sends-email', title: 'sends the confirmation email', line: 84, fail: false },
];

const MIN = 60_000;

function exec(
  runId: string,
  t: (typeof TESTS)[number],
  status: 'passed' | 'failed',
  startedAt: Date,
): TestExecution {
  const failed = status === 'failed';
  return {
    id: randomUUID(),
    runId,
    testId: t.id,
    title: t.title,
    titlePath: ['checkout', t.title],
    file: SPEC_FILE,
    projectName: PROJECT_NAME,
    status,
    durationMs: failed ? 30_000 : 800 + t.line * 7,
    retry: 0,
    errorMessage: failed
      ? `Timeout 30000ms exceeded.\n  at ${SPEC_FILE}:${t.line}`
      : null,
    shardIndex: null,
    line: t.line,
    startedAt,
    createdAt: new Date(),
  };
}

const project = await resolveProject();

const now = Date.now();
const ciRunId = `seed-retry-${now}`;
const commitSha = randomUUID().replace(/-/g, '').slice(0, 40);
const shared = {
  projectId: project.id,
  environment: 'staging',
  commitSha,
  branch: 'main',
  authorEmail: seedEmail || 'dev@example.com',
  authorName: 'Seed Bot',
  // Who triggered the CI run (distinct from the commit author above); here a bot,
  // to show the "triggered by" attribution and its tooltip.
  triggeredBy: 'github-actions[bot]',
  ciProvider: 'github',
  ciRunId,
  ciRunUrl: 'https://github.com/getnijam/demo/actions/runs/1',
};

// Attempt 1: the full suite runs; two tests fail.
const [attempt1] = await db
  .insert(runs)
  .values({
    ...shared,
    status: 'failed',
    hadFailure: true,
    groupKey: `${ciRunId}#1`,
    ciRunAttempt: 1,
    partialRerun: false,
    startedAt: new Date(now - 20 * MIN),
    finishedAt: new Date(now - 18 * MIN),
    statTotal: TESTS.length,
    statPassed: TESTS.filter((t) => !t.fail).length,
    statFailed: TESTS.filter((t) => t.fail).length,
    statSkipped: 0,
    statFlaky: 0,
  })
  .returning();

await db.insert(testExecutions).values(
  TESTS.map((t) =>
    exec(attempt1!.id, t, t.fail ? 'failed' : 'passed', new Date(now - 20 * MIN)),
  ),
);

// Attempt 2: re-run ONLY the two failures (partialRerun); both pass now.
const rerun = TESTS.filter((t) => t.fail);
const [attempt2] = await db
  .insert(runs)
  .values({
    ...shared,
    status: 'passed',
    hadFailure: false,
    groupKey: `${ciRunId}#2`,
    ciRunAttempt: 2,
    partialRerun: true,
    startedAt: new Date(now - 10 * MIN),
    finishedAt: new Date(now - 9 * MIN),
    statTotal: rerun.length,
    statPassed: rerun.length,
    statFailed: 0,
    statSkipped: 0,
    statFlaky: 0,
  })
  .returning();

await db.insert(testExecutions).values(
  rerun.map((t) => exec(attempt2!.id, t, 'passed', new Date(now - 10 * MIN))),
);

const webUrl = process.env.WEB_URL ?? 'http://localhost:5173';
const runPath = `/orgs/${project.orgId}/projects/${project.id}/runs`;

console.log('\n✅ Seeded a clubbed re-run (retried success)');
console.log('  project     :', project.name, `(${project.id})`);
console.log('  ciRunId     :', ciRunId);
console.log('  attempt 1   :', attempt1!.id, '→ failed (2 of 5 tests)');
console.log('  attempt 2   :', attempt2!.id, '→ passed (re-ran the 2 failures, both recovered)');
console.log('\nView it:');
console.log('  runs list   :', `${webUrl}${runPath}`);
console.log('  run detail  :', `${webUrl}${runPath}/${attempt2!.id}`);
console.log('\nExpect: a "2 attempts" badge, a flaky (recovered) rolled-up status, and the attempt switcher.');
process.exit(0);
