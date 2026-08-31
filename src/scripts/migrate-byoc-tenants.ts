import '../lib/load-env.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { db } from '../db/client.js';
import { orgByocConfigs } from '../db/schema/index.js';
import { runTenantMigrations, TENANT_SCHEMA_VERSION } from '../db/tenant/migrate.js';
import { decryptSecret } from '../lib/crypto.js';

// Bring every ACTIVE BYO-DB org's tenant schema up to date.
//
// `runTenantMigrations` is only ever called from `updateByocConfig`, so an org that
// enabled BYOC before a new tenant migration shipped never receives it. That is not
// cosmetic: quarantine reads sit on the hot path of getRun, getRunFileTests and the
// three test lists, and run finalization calls them too, so a missing table 500s the
// core pages for that org.
//
// Read-only by default: it reports what each tenant DB is missing and changes nothing.
// Pass --apply to actually migrate. Drizzle tracks applied migrations in the tenant's
// own `__drizzle_migrations`, so applying is idempotent and safe to re-run.
//
//   npx tsx src/scripts/migrate-byoc-tenants.ts           # report
//   npx tsx src/scripts/migrate-byoc-tenants.ts --apply   # migrate + record the version

const apply = process.argv.includes('--apply');

const journalPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '../db/tenant/migrations/meta/_journal.json',
);
const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
  entries: { idx: number; tag: string }[];
};
const expected = journal.entries.map((e) => e.tag);

/** Which migration tags a tenant DB has actually applied, by its own ledger. */
async function appliedTags(dsn: string): Promise<string[] | null> {
  const pool = new pg.Pool({ connectionString: dsn, connectionTimeoutMillis: 10_000 });
  try {
    // Drizzle's node-postgres migrator records into drizzle.__drizzle_migrations, one
    // row per applied migration in order. It stores hashes, not tags, so match on count:
    // migrations only ever append, so N applied means the first N tags in the journal.
    const res = await pool.query<{ n: string }>(
      `select count(*)::text as n from drizzle.__drizzle_migrations`,
    );
    return expected.slice(0, Number(res.rows[0]?.n ?? 0));
  } catch {
    // No ledger table at all: nothing has ever been migrated here.
    return null;
  } finally {
    await pool.end();
  }
}

const rows = await db.query.orgByocConfigs.findMany({
  columns: { orgId: true, dbEnabled: true, dbStatus: true, dbDsnEncrypted: true, dbSchemaVersion: true },
});
const active = rows.filter((r) => r.dbEnabled && r.dbStatus === 'active' && r.dbDsnEncrypted);

console.log(`Target schema: ${TENANT_SCHEMA_VERSION}`);
console.log(`Active BYO-DB orgs: ${active.length}${apply ? '' : '   (report only, pass --apply to migrate)'}\n`);

let behind = 0;
let migrated = 0;
let failed = 0;

for (const row of active) {
  const dsn = decryptSecret(row.dbDsnEncrypted!);
  let tags: string[] | null;
  try {
    tags = await appliedTags(dsn);
  } catch (err) {
    failed += 1;
    console.log(`${row.orgId}  UNREACHABLE  ${err instanceof Error ? err.message : String(err)}`);
    continue;
  }

  const missing = tags === null ? expected : expected.filter((t) => !tags.includes(t));
  // The recorded version is shown alongside because it was buggy for a long while (it
  // was never bumped past 0000), so it can disagree with the tenant's own ledger.
  const recorded = row.dbSchemaVersion ?? 'null';

  if (missing.length === 0) {
    console.log(`${row.orgId}  up to date        (recorded: ${recorded})`);
    if (apply && recorded !== TENANT_SCHEMA_VERSION) {
      await db
        .update(orgByocConfigs)
        .set({ dbSchemaVersion: TENANT_SCHEMA_VERSION, updatedAt: new Date() })
        .where(eq(orgByocConfigs.orgId, row.orgId));
      console.log(`${' '.repeat(38)}corrected recorded version to ${TENANT_SCHEMA_VERSION}`);
    }
    continue;
  }

  behind += 1;
  console.log(`${row.orgId}  MISSING ${missing.length}: ${missing.join(', ')}  (recorded: ${recorded})`);
  if (!apply) continue;

  try {
    await runTenantMigrations(dsn);
    await db
      .update(orgByocConfigs)
      .set({ dbSchemaVersion: TENANT_SCHEMA_VERSION, dbLastCheckedAt: new Date(), dbLastError: null, updatedAt: new Date() })
      .where(eq(orgByocConfigs.orgId, row.orgId));
    migrated += 1;
    console.log(`${' '.repeat(38)}migrated to ${TENANT_SCHEMA_VERSION}`);
  } catch (err) {
    failed += 1;
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(orgByocConfigs)
      .set({ dbLastError: message, dbLastCheckedAt: new Date(), updatedAt: new Date() })
      .where(eq(orgByocConfigs.orgId, row.orgId));
    console.log(`${' '.repeat(38)}FAILED: ${message}`);
  }
}

console.log(
  `\n${active.length} active, ${behind} behind${apply ? `, ${migrated} migrated` : ''}${failed ? `, ${failed} failed` : ''}.`,
);
process.exit(failed > 0 ? 1 : 0);
