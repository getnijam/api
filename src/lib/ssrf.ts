import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { HttpError } from './errors.js';

// SSRF guards for BYOC. A BYOC admin supplies a Postgres DSN and (for S3-compatible
// storage) a custom endpoint, both of which our server then connects to. Since Nijam is
// hosted SaaS, a customer's database/bucket must be reachable at a PUBLIC address, so we
// reject private, loopback, link-local (incl. cloud metadata 169.254.169.254), and ULA
// targets, resolving hostnames first so a public name can't point at an internal IP.
// This is defense-in-depth (the caller is already an authenticated, paying admin).

/** Whether an IP literal is in a private / loopback / link-local / ULA range. */
function isPrivateIp(ip: string): boolean {
  const v = ip.toLowerCase();
  if (v === '::1' || v === '::') return true; // IPv6 loopback / unspecified
  if (v.startsWith('fe80:')) return true; // IPv6 link-local
  if (v.startsWith('fc') || v.startsWith('fd')) return true; // IPv6 unique-local (fc00::/7)
  // IPv4 (and IPv4-mapped IPv6 like ::ffff:10.0.0.1)
  const v4 = v.startsWith('::ffff:') ? v.slice(7) : v;
  return /^(0\.|127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(v4);
}

/** Reject a host that is (or resolves to) a private/loopback/link-local address. */
async function assertPublicHost(host: string): Promise<void> {
  const h = host.toLowerCase().replace(/^\[|\]$/g, ''); // strip IPv6 brackets
  if (
    !h ||
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    throw new HttpError(400, 'BYOC_HOST_NOT_ALLOWED');
  }
  if (isIP(h)) {
    if (isPrivateIp(h)) throw new HttpError(400, 'BYOC_HOST_NOT_ALLOWED');
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(h, { all: true });
  } catch {
    throw new HttpError(400, 'BYOC_HOST_NOT_ALLOWED', { message: `Could not resolve host "${host}".` });
  }
  if (addresses.some((a) => isPrivateIp(a.address))) {
    throw new HttpError(400, 'BYOC_HOST_NOT_ALLOWED');
  }
}

/** The host of a Postgres DSN, from either URL form or a `host=` keyword string. */
function dsnHost(dsn: string): string | null {
  try {
    const h = new URL(dsn).hostname;
    if (h) return h;
  } catch {
    // not URL form; fall through to keyword form
  }
  const m = dsn.match(/(?:^|\s)host=([^\s]+)/i);
  return m ? m[1]! : null;
}

/** Reject a BYOC database DSN that targets a non-public host. */
export async function assertPublicDsn(dsn: string): Promise<void> {
  const host = dsnHost(dsn);
  if (!host) {
    throw new HttpError(400, 'BYOC_INVALID_CONFIG', {
      message: 'Could not determine the database host from the connection string.',
    });
  }
  await assertPublicHost(host);
}

/** Reject a BYOC storage endpoint URL that targets a non-public host. */
export async function assertPublicEndpoint(endpoint: string): Promise<void> {
  let host: string;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    throw new HttpError(400, 'BYOC_INVALID_CONFIG', { message: 'The storage endpoint is not a valid URL.' });
  }
  await assertPublicHost(host);
}
