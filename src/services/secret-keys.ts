import { db } from '../db/client.js';
import { secretKeys } from '../db/schema/index.js';
import type { Project, SecretKey } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';

/**
 * Token prefixes per key kind — visually distinguishable and secret-scanner
 * friendly: `nij_sk_` ingest (CI uploads), `nij_rk_` read (MCP/integrations).
 * Stored on the row for masked display.
 */
export const KEY_PREFIXES = { ingest: 'nij_sk_', read: 'nij_rk_' } as const;
export const SECRET_KEY_PREFIX = KEY_PREFIXES.ingest;

export interface MintSecretKeyInput {
  orgId: string;
  projectId: string | null;
  scope: 'org' | 'project';
  kind: 'ingest' | 'read';
  name: string;
  createdByUserId: string;
}

/**
 * Mint a secret key: generate the raw token, store only its hash, and return
 * both the row and the cleartext (shown to the user exactly once).
 */
export async function mintSecretKey(
  input: MintSecretKeyInput,
): Promise<{ key: SecretKey; token: string }> {
  const prefix = KEY_PREFIXES[input.kind];
  const token = `${prefix}${generateToken(24)}`;
  const [key] = await db
    .insert(secretKeys)
    .values({
      orgId: input.orgId,
      projectId: input.projectId,
      scope: input.scope,
      kind: input.kind,
      name: input.name,
      tokenHash: hashToken(token),
      prefix,
      last4: token.slice(-4),
      createdByUserId: input.createdByUserId,
    })
    .returning();
  return { key: key!, token };
}

/**
 * Whether a secret key is allowed to ingest for a given project. The single
 * authorization predicate used by all three ingest routes: the key must belong
 * to the project's org, and a project-scoped key must target that exact project.
 */
export function keyAllowsProject(key: SecretKey, project: Project): boolean {
  if (key.orgId !== project.orgId) return false;
  return key.scope === 'org' || key.projectId === project.id;
}
