// Allow the Playwright trace viewer (and the dashboard) to fetch artifact links
// cross-origin, on whichever store this instance uses (STORAGE_PROVIDER). The trace
// viewer reads trace bytes via fetch(), which is CORS-enforced; inline <img>/<video>
// do not need this.
//
// The API does this itself on every production boot. Run the script when that boot
// step logged "could not set the bucket CORS policy": setting a bucket policy needs
// admin-level storage credentials, which the runtime credentials often are not. Point
// the storage variables at an admin credential for this one run, or paste the same
// origins into your provider's dashboard instead.
//
// Additive and re-runnable: existing rules are kept, and nothing is written when the
// origins are already allowed. Run:
//   npx tsx scripts/setup-storage-cors.ts
import '../src/lib/load-env.js';
import { artifactCorsOrigins, ensureArtifactCors, storageConfig } from '../src/services/storage.js';

const { provider } = storageConfig();
await ensureArtifactCors();
console.log(`Storage (${provider}) allows GET from: ${artifactCorsOrigins().join(', ')}`);
