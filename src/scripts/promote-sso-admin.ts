import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgMembers, users } from '../db/schema/index.js';
import { and, eq } from 'drizzle-orm';

const orgId = '04aa624c-a6a0-4599-870a-1a8f00bbd67f';
const email = 'akhil@nijam.dev';

const u = await db.query.users.findFirst({ where: eq(users.email, email) });
if (!u) {
  console.error('user not found:', email);
  process.exit(1);
}

const res = await db
  .update(orgMembers)
  .set({ role: 'admin' })
  .where(and(eq(orgMembers.orgId, orgId), eq(orgMembers.userId, u.id)))
  .returning();

console.log('updated rows:', res.length, res.map((r) => ({ role: r.role })));
process.exit(0);
