import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgs } from '../db/schema/index.js';
import { eq } from 'drizzle-orm';

const id = process.argv[2] ?? 'dea20b78-84e5-408a-8a32-5bb0bcf50215';
const res = await db
  .update(orgs)
  .set({ plan: 'pro' })
  .where(eq(orgs.id, id))
  .returning({ id: orgs.id, name: orgs.name, plan: orgs.plan });

if (res.length === 0) console.log('NO_ORG', id);
else console.log('OK', JSON.stringify(res[0]));
process.exit(0);
