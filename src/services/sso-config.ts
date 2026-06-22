import { promises as dns } from 'node:dns';
import { and, eq, isNotNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { orgs, orgSsoConnections, orgSsoDomains } from '../db/schema/index.js';
import type { OrgSsoConnection } from '../db/schema/index.js';
import { decryptSecret } from '../lib/crypto.js';
import type { OidcClientConfig } from './oidc/oidc.js';

// Loading + light validation for per-org SSO connections. No global env config (each
// org brings its own IdP); the redirect_uri base reuses API_PUBLIC_URL like the
// social-login + Slack/GitHub integrations.

// Public/consumer email providers can never be claimed as an org SSO domain — doing so
// would let one org hijack every Gmail/Outlook user's login. Not exhaustive; the common
// ones. (Domain ownership is still DNS-verified on top of this.)
const PUBLIC_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'msn.com', 'yahoo.com', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'mail.com', 'zoho.com',
  'yandex.com', 'pm.me', 'fastmail.com', 'hey.com', 'qq.com', '163.com',
]);

export function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isPublicEmailDomain(domain: string): boolean {
  return PUBLIC_EMAIL_DOMAINS.has(normalizeDomain(domain));
}

/** The domain part of an email, lowercased, or '' if malformed. */
export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  return at === -1 ? '' : email.slice(at + 1).toLowerCase();
}

function redirectUri(): string {
  const base = (process.env.API_PUBLIC_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
  return `${base}/v1/auth/sso/callback`;
}

/** The active connection that owns a **verified** email domain, or null. */
export async function findActiveConnectionByDomain(
  domain: string,
): Promise<OrgSsoConnection | null> {
  const row = await db
    .select({ conn: orgSsoConnections })
    .from(orgSsoDomains)
    .innerJoin(orgSsoConnections, eq(orgSsoConnections.id, orgSsoDomains.connectionId))
    .where(
      and(
        eq(orgSsoDomains.domain, normalizeDomain(domain)),
        isNotNull(orgSsoDomains.verifiedAt),
        eq(orgSsoConnections.status, 'active'),
      ),
    )
    .limit(1);
  return row[0]?.conn ?? null;
}

/**
 * Whether an email must use SSO (so password + social login are blocked for it). True
 * only when the email's domain maps to a **verified** domain of an **active**,
 * **enforced** connection on a **Pro** org — disabling SSO or downgrading lifts it
 * (fail-safe so a broken IdP / lapsed plan never permanently locks everyone out).
 */
export async function isSsoEnforced(email: string): Promise<boolean> {
  const domain = emailDomain(email);
  if (!domain) return false;
  const conn = await findActiveConnectionByDomain(domain);
  if (!conn || !conn.enforced) return false;
  const org = await db.query.orgs.findFirst({ where: eq(orgs.id, conn.orgId) });
  return Boolean(org && org.plan === 'pro');
}

/** Load a connection by id (any status). */
export async function loadConnection(id: string): Promise<OrgSsoConnection | null> {
  const conn = await db.query.orgSsoConnections.findFirst({
    where: eq(orgSsoConnections.id, id),
  });
  return conn ?? null;
}

/** The verified domains for a connection, lowercased. */
export async function verifiedDomainsFor(connectionId: string): Promise<Set<string>> {
  const rows = await db
    .select({ domain: orgSsoDomains.domain })
    .from(orgSsoDomains)
    .where(
      and(eq(orgSsoDomains.connectionId, connectionId), isNotNull(orgSsoDomains.verifiedAt)),
    );
  return new Set(rows.map((r) => r.domain));
}

/** Decrypt the connection's stored client secret into a ready-to-use OIDC config. */
export function clientConfigFor(conn: OrgSsoConnection): OidcClientConfig {
  return {
    clientId: conn.clientId,
    clientSecret: decryptSecret(conn.clientSecretEnc),
    redirectUri: redirectUri(),
  };
}

// --- DNS domain-ownership verification ---------------------------------------------
// The admin proves they own a domain by publishing a TXT record before it can route a
// login (stops one org from claiming another's — or a public — domain).

export function verificationTxtName(domain: string): string {
  return `_nijam-sso.${normalizeDomain(domain)}`;
}

export function verificationTxtValue(token: string): string {
  return `nijam-sso-verification=${token}`;
}

/** Resolve the domain's TXT records and check the expected verification value is present. */
export async function checkDomainTxt(domain: string, token: string): Promise<boolean> {
  const expected = verificationTxtValue(token);
  try {
    const records = await dns.resolveTxt(verificationTxtName(domain));
    // Each record is an array of string chunks that must be concatenated.
    return records.some((chunks) => chunks.join('').trim() === expected);
  } catch {
    return false; // NXDOMAIN / no records / DNS error → not verified (yet).
  }
}
