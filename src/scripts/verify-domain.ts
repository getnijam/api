import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgSsoDomains } from '../db/schema/index.js';
import { eq } from 'drizzle-orm';
const r = await db.update(orgSsoDomains).set({ verifiedAt: new Date() })
  .where(eq(orgSsoDomains.domain, 'nijam.dev')).returning({ d: orgSsoDomains.domain });
console.log('VERIFIED', JSON.stringify(r));
process.exit(0);
