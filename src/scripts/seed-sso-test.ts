import '../lib/load-env.js';
import { db } from '../db/client.js';
import {
  orgs,
  orgMembers,
  orgSsoConnections,
  orgSsoDomains,
  users,
} from '../db/schema/index.js';
import { eq } from 'drizzle-orm';
import { encryptSecret, generateToken } from '../lib/crypto.js';

// One-off: stand up a Pro org with an Okta SSO connection + a pre-verified domain so a
// real end-to-end SSO login can be tested without DNS-verifying a domain we don't own.
// Usage: npx tsx src/scripts/seed-sso-test.ts <issuer> <clientId> <clientSecret> <domain> [adminEmail]
//   adminEmail (optional): an existing user's email to seed as the org's first admin; if
//   omitted, the org has no members until the first SSO login JIT-provisions one.
const [issuer, clientId, clientSecret, domain, adminEmail] = process.argv.slice(2);
if (!issuer || !clientId || !clientSecret || !domain) {
  console.error(
    'usage: npx tsx src/scripts/seed-sso-test.ts <issuer> <clientId> <clientSecret> <domain> [adminEmail]',
  );
  process.exit(1);
}

const [org] = await db
  .insert(orgs)
  .values({ name: 'SSO Test Org', plan: 'pro' })
  .returning();

const [conn] = await db
  .insert(orgSsoConnections)
  .values({
    orgId: org!.id,
    provider: 'okta',
    issuerUrl: issuer.replace(/\/+$/, ''),
    clientId,
    clientSecretEnc: encryptSecret(clientSecret),
    jitProvisioning: true,
    defaultRole: 'member',
    status: 'active',
  })
  .returning();

await db.insert(orgSsoDomains).values({
  connectionId: conn!.id,
  orgId: org!.id,
  domain: domain.toLowerCase(),
  verifiedAt: new Date(), // pre-verified — skips the DNS TXT check for testing
  verificationToken: generateToken(16),
});

if (adminEmail) {
  const u = await db.query.users.findFirst({ where: eq(users.email, adminEmail.toLowerCase()) });
  if (u) {
    await db.insert(orgMembers).values({ orgId: org!.id, userId: u.id, role: 'admin' });
    console.log(`Added ${adminEmail} as admin of the org.`);
  } else {
    console.log(`No existing user ${adminEmail}; the org starts empty (first SSO login provisions a member).`);
  }
}

console.log('\n✅ Seeded SSO test org');
console.log('  orgId       :', org!.id);
console.log('  plan        : pro');
console.log('  issuer      :', conn!.issuerUrl);
console.log('  verified dom:', domain.toLowerCase());
console.log('\nNow log in via the web app → "Sign in with SSO" with an Okta user on @' + domain.toLowerCase());
process.exit(0);
