import '../lib/load-env.js';
import { db } from '../db/client.js';
import { orgDomains } from '../db/schema/index.js';
import { eq } from 'drizzle-orm';
const r = await db.update(orgDomains).set({ verifiedAt: new Date() })
  .where(eq(orgDomains.domain, 'nijam.dev')).returning({ d: orgDomains.domain });
console.log('VERIFIED', JSON.stringify(r));
process.exit(0);
