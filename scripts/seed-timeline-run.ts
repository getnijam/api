/**
 * One-off dev seed: insert a finished, multi-shard, multi-browser run so the run
 * timeline view has something rich to render. Run with:
 *   npx tsx scripts/seed-timeline-run.ts
 * Deletes nothing; prints the new run id + URL.
 */
import '../src/lib/load-env.js'; // must run before the db client reads DATABASE_URL
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { projects, runs, testExecutions } from '../src/db/schema/index.js';

// Target project: `npx tsx scripts/seed-timeline-run.ts <projectId>`, defaults to
// "New Web App" in the local dev DB.
const PROJECT_ID = process.argv[2] ?? 'fed97d67-ad35-4d29-ac8a-9894034b3ebb';

type Plan = {
  file: string;
  project: string;
  shardIndex: number;
  tests: number;
  durationSec: number; // wall span of the file on its lane
  outcome: 'passed' | 'failed' | 'flaky';
};

// chromium sharded 4 ways, firefox sharded 2 ways. Files are laid end to end per
// (project, shard) lane in array order, so each lane becomes a sequential Gantt row.
const PLAN: Plan[] = [
  // chromium shard 1
  { file: 'e2e/auth/login.spec.ts', project: 'chromium', shardIndex: 1, tests: 3, durationSec: 48, outcome: 'passed' },
  { file: 'e2e/auth/signup.spec.ts', project: 'chromium', shardIndex: 1, tests: 2, durationSec: 71, outcome: 'flaky' },
  { file: 'e2e/auth/reset-password.spec.ts', project: 'chromium', shardIndex: 1, tests: 2, durationSec: 34, outcome: 'passed' },
  // chromium shard 2
  { file: 'e2e/vault/file-markdown-order.spec.ts', project: 'chromium', shardIndex: 2, tests: 2, durationSec: 87, outcome: 'passed' },
  { file: 'e2e/vault/upload.spec.ts', project: 'chromium', shardIndex: 2, tests: 3, durationSec: 62, outcome: 'flaky' },
  { file: 'e2e/vault/search.spec.ts', project: 'chromium', shardIndex: 2, tests: 2, durationSec: 40, outcome: 'passed' },
  // chromium shard 3
  { file: 'e2e/dashboard/overview.spec.ts', project: 'chromium', shardIndex: 3, tests: 3, durationSec: 55, outcome: 'passed' },
  { file: 'e2e/dashboard/filters.spec.ts', project: 'chromium', shardIndex: 3, tests: 2, durationSec: 92, outcome: 'failed' },
  { file: 'e2e/runs/detail.spec.ts', project: 'chromium', shardIndex: 3, tests: 2, durationSec: 44, outcome: 'passed' },
  // chromium shard 4
  { file: 'e2e/settings/profile.spec.ts', project: 'chromium', shardIndex: 4, tests: 2, durationSec: 38, outcome: 'passed' },
  { file: 'e2e/settings/security.spec.ts', project: 'chromium', shardIndex: 4, tests: 2, durationSec: 66, outcome: 'passed' },
  { file: 'e2e/checkout/checkout.spec.ts', project: 'chromium', shardIndex: 4, tests: 1, durationSec: 121, outcome: 'flaky' },
  // firefox shard 1
  { file: 'e2e/auth/login.spec.ts', project: 'firefox', shardIndex: 1, tests: 2, durationSec: 58, outcome: 'passed' },
  { file: 'e2e/vault/upload.spec.ts', project: 'firefox', shardIndex: 1, tests: 2, durationSec: 74, outcome: 'passed' },
  // firefox shard 2
  { file: 'e2e/dashboard/overview.spec.ts', project: 'firefox', shardIndex: 2, tests: 2, durationSec: 63, outcome: 'failed' },
  { file: 'e2e/checkout/checkout.spec.ts', project: 'firefox', shardIndex: 2, tests: 1, durationSec: 47, outcome: 'passed' },
];

const GAP_SEC = 3; // small idle gap between files on a lane

type Row = typeof testExecutions.$inferInsert;

async function main() {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, PROJECT_ID) });
  if (!project) throw new Error(`Project ${PROJECT_ID} not found`);

  const runId = randomUUID();
  const runStart = new Date(Date.now() - 20 * 60_000); // ~20 min ago
  const runStartMs = runStart.getTime();

  const rows: Row[] = [];
  const counts = { total: 0, passed: 0, failed: 0, flaky: 0, skipped: 0 };
  // Per-lane cursor (project+shard) so files stack sequentially in wall-clock.
  const laneCursor = new Map<string, number>();
  let maxEndSec = 0;

  for (const p of PLAN) {
    const laneKey = `${p.project}#${p.shardIndex}`;
    const startSec = laneCursor.get(laneKey) ?? 0;
    // Spread the file's tests across its wall span.
    const perTest = Math.max(4, Math.floor(p.durationSec / p.tests));

    for (let i = 0; i < p.tests; i++) {
      const testId = `${p.file}#${p.project}#${i}`;
      const testStartSec = startSec + i * perTest;
      const startedAt = new Date(runStartMs + testStartSec * 1000);
      const durationMs = Math.round(perTest * 0.85 * 1000);

      // The first test of a file carries the file's outcome; the rest pass.
      const outcome = i === 0 ? p.outcome : 'passed';

      if (outcome === 'flaky') {
        // retry 0 fails, retry 1 passes → flaky
        rows.push(mkRow(runId, testId, p, i, startedAt, durationMs, 'failed', 0, 'Flake: element detached from DOM'));
        rows.push(mkRow(runId, testId, p, i, new Date(startedAt.getTime() + durationMs + 500), durationMs, 'passed', 1, null));
      } else if (outcome === 'failed') {
        rows.push(mkRow(runId, testId, p, i, startedAt, durationMs, 'failed', 0, "expect(received).toBeVisible()\n\nLocator: getByRole('button', { name: 'Save' })"));
      } else {
        rows.push(mkRow(runId, testId, p, i, startedAt, durationMs, 'passed', 0, null));
      }

      counts.total += 1;
      counts[outcome] += 1;
    }

    const endSec = startSec + p.durationSec;
    laneCursor.set(laneKey, endSec + GAP_SEC);
    maxEndSec = Math.max(maxEndSec, endSec);
  }

  const finishedAt = new Date(runStartMs + (maxEndSec + 5) * 1000);
  const shardTotal = Math.max(...PLAN.map((p) => p.shardIndex));

  await db.insert(runs).values({
    id: runId,
    projectId: PROJECT_ID,
    status: counts.failed > 0 ? 'failed' : 'passed',
    hadFailure: counts.failed > 0,
    shardTotal,
    shardsReported: Array.from({ length: shardTotal }, (_, i) => i + 1),
    commitSha: randomUUID().replace(/-/g, '').slice(0, 40),
    branch: 'seed/timeline-demo',
    authorEmail: 'dev@example.com',
    authorName: 'Seed Script',
    ciProvider: 'github',
    startedAt: runStart,
    finishedAt,
    statTotal: counts.total,
    statPassed: counts.passed + counts.flaky, // passed incl. flaky (matches ingest)
    statFailed: counts.failed,
    statSkipped: counts.skipped,
    statFlaky: counts.flaky,
  });

  // Insert in chunks to stay well under any parameter limits.
  for (let i = 0; i < rows.length; i += 100) {
    await db.insert(testExecutions).values(rows.slice(i, i + 100));
  }

  console.log('Seeded run:', runId);
  console.log('Executions inserted:', rows.length);
  console.log('Counts:', counts, 'shards:', shardTotal);
  console.log(`URL: /orgs/${project.orgId}/projects/${PROJECT_ID}/runs/${runId}?view=timeline`);
  process.exit(0);
}

function mkRow(
  runId: string,
  testId: string,
  p: Plan,
  testIndex: number,
  startedAt: Date,
  durationMs: number,
  status: string,
  retry: number,
  errorMessage: string | null,
): Row {
  const titlePath = [...p.file.split('/').slice(-1), `test ${testIndex + 1}`];
  return {
    id: randomUUID(),
    runId,
    testId,
    title: `${p.file.split('/').pop()} › test ${testIndex + 1}`,
    titlePath,
    file: p.file,
    projectName: p.project,
    status,
    durationMs,
    retry,
    errorMessage,
    shardIndex: p.shardIndex,
    line: 10 + testIndex * 12,
    startedAt,
  };
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
