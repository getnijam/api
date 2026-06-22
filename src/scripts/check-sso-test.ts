import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgMembers, ssoIdentities, users } from '../db/schema/index.js';
import { ilike, eq } from 'drizzle-orm';

const u = await db.select().from(users).where(ilike(users.email, '%@nijam.dev'));
console.log('users @nijam.dev:', u.map((x) => ({ id: x.id, email: x.email, verified: !!x.emailVerifiedAt })));

const ids = await db.select().from(ssoIdentities);
console.log('sso_identities rows:', ids.length, ids.map((x) => ({ sub: x.sub, email: x.email })));

for (const user of u) {
  const m = await db.select().from(orgMembers).where(eq(orgMembers.userId, user.id));
  console.log(`memberships for ${user.email}:`, m.map((x) => ({ orgId: x.orgId, role: x.role })));
}
process.exit(0);
