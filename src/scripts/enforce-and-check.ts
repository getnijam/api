import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgs, orgSsoConnections, orgSsoDomains, users } from '../db/schema/index.js';
import { eq } from 'drizzle-orm';

const orgId = '04aa624c-a6a0-4599-870a-1a8f00bbd67f';

// Clean up the junk user the smoke test accidentally created.
await db.delete(users).where(eq(users.email, 'new@nijam.dev'));

// Inspect current state.
const org = await db.query.orgs.findFirst({ where: eq(orgs.id, orgId) });
console.log('org plan:', org?.plan);

const conn = await db.query.orgSsoConnections.findFirst({
  where: eq(orgSsoConnections.orgId, orgId),
});
console.log('conn:', conn ? { status: conn.status, enforced: conn.enforced, issuer: conn.issuerUrl } : null);

if (conn) {
  const doms = await db.select().from(orgSsoDomains).where(eq(orgSsoDomains.connectionId, conn.id));
  console.log('domains:', doms.map((d) => ({ domain: d.domain, verified: d.verifiedAt !== null })));

  const r = await db
    .update(orgSsoConnections)
    .set({ enforced: true })
    .where(eq(orgSsoConnections.id, conn.id))
    .returning({ enforced: orgSsoConnections.enforced });
  console.log('set enforced ->', JSON.stringify(r));
}
process.exit(0);
