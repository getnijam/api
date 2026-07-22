import '../lib/load-env.js';
import { eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgByocConfigs } from '../db/schema/index.js';
import { decryptSecret } from '../lib/crypto.js';
import { redactDsn } from '../services/byoc.js';

// Recompute db_dsn_summary from the stored DSN for every BYOC org. Idempotent; re-run whenever
// the redaction format changes (or to backfill orgs that connected before the column existed).
const rows = await db.query.orgByocConfigs.findMany({
  where: isNotNull(orgByocConfigs.dbDsnEncrypted),
  columns: { orgId: true, dbDsnEncrypted: true },
});

let updated = 0;
for (const row of rows) {
  if (!row.dbDsnEncrypted) continue;
  const summary = redactDsn(decryptSecret(row.dbDsnEncrypted));
  await db
    .update(orgByocConfigs)
    .set({ dbDsnSummary: summary })
    .where(eq(orgByocConfigs.orgId, row.orgId));
  updated += 1;
}

console.log(`OK backfilled ${updated} of ${rows.length} row(s)`);
process.exit(0);
