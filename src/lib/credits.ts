/**
 * Framework-weighted billing credits.
 *
 * Pricing is in *credits* — 1 credit = $0.001. A Playwright test costs 1 credit;
 * pytest/Vitest tests cost 0.01 credit each (1 credit = 100 of them), since they
 * are far more numerous and cheaper to produce than Playwright E2E tests.
 *
 * To keep the period counter + cap math exact (no float drift) we account in
 * **centicredits** (1 credit = 100 centicredits): a Playwright test = 100, a
 * pytest/Vitest test = 1. Divide by `CENTICREDITS_PER_CREDIT` to get credits for
 * the Polar meter and the UI.
 */

export const CENTICREDITS_PER_CREDIT = 100;

type Framework = 'playwright' | 'pytest' | 'vitest' | null;

/** Centicredits a batch of `testCount` tests costs, given the project's framework. */
export function creditUnitsFor(framework: Framework, testCount: number): number {
  // null = legacy project, treated as Playwright.
  const perTest = framework === 'pytest' || framework === 'vitest' ? 1 : CENTICREDITS_PER_CREDIT;
  return testCount * perTest;
}

/** Convert centicredits → credits (the unit shown to users + sent to Polar). */
export function toCredits(creditUnits: number): number {
  return creditUnits / CENTICREDITS_PER_CREDIT;
}
