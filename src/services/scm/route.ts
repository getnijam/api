import type { Run } from '../../db/schema/index.js';
import { githubDriver } from './github/driver.js';
import { gitlabDriver } from './gitlab/driver.js';
import type { ScmConnection, ScmDriver, ScmProvider } from './types.js';

/**
 * Which provider owns a run. An org can have both connected, and a run's
 * `repository` string ("owner/repo" vs "group/project") is indistinguishable
 * between them, so posting to the wrong one 404s and flips that provider's health
 * to `error`. The rule:
 *
 *  1. `run.ciProvider` names a provider ('github' / 'gitlab') → only that one posts.
 *  2. Otherwise (null, 'generic', 'circleci', 'bitbucket') → the org's single
 *     connected provider posts.
 *  3. Both connected and the CI provider unknown → nobody posts. Guessing would
 *     mean a guaranteed 404 for one of them.
 */
const DRIVERS: ScmDriver[] = [githubDriver, gitlabDriver];

export interface PickedDriver {
  driver: ScmDriver;
  connection: ScmConnection;
}

function driverFor(provider: ScmProvider): ScmDriver | undefined {
  return DRIVERS.find((d) => d.provider === provider && d.configured());
}

export async function pickDriver(run: Run, orgId: string): Promise<PickedDriver | null> {
  // Every provider posts against a repository path; without one there is nowhere
  // to post (a local run, or CI that exposes no repo slug).
  if (!run.repository) return null;

  if (run.ciProvider === 'github' || run.ciProvider === 'gitlab') {
    const driver = driverFor(run.ciProvider);
    if (!driver) return null;
    const connection = await driver.connection(orgId);
    return connection ? { driver, connection } : null;
  }

  const connected: PickedDriver[] = [];
  for (const driver of DRIVERS) {
    if (!driver.configured()) continue;
    const connection = await driver.connection(orgId);
    if (connection) connected.push({ driver, connection });
  }
  if (connected.length === 1) return connected[0]!;
  if (connected.length > 1) {
    console.warn(
      `[nijam] scm dispatch skipped: ${connected.length} providers connected and run.ciProvider is ${run.ciProvider ?? 'unset'}`,
    );
  }
  return null;
}
