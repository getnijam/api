import '../lib/load-env.js';
import { resolveOrgForProject } from '../db/data-db.js';
import { getArtifactStore, artifactCorsOrigins } from '../services/storage.js';

// Apply the artifact CORS policy to a BYOC org's bucket so the Playwright trace viewer can
// fetch traces cross-origin. Pass a projectId (defaults to the smoke-test project).
const projectId = process.argv[2] ?? 'afb19142-b193-42e7-b8f3-22436e46c8e3';

const orgId = await resolveOrgForProject(projectId);
if (!orgId) {
  console.log('NO_ORG for project', projectId);
  process.exit(1);
}

const store = await getArtifactStore(orgId);
const origins = artifactCorsOrigins();
await store.configureCors(origins);
console.log('OK CORS set for org', orgId, '->', origins.join(', '));
process.exit(0);
