import { db } from '../db/client.js';
import { secretKeys } from '../db/schema/index.js';
import type { Project, SecretKey } from '../db/schema/index.js';
import { generateToken, hashToken } from '../lib/crypto.js';

/** All Nijam ingest credentials share this prefix; stored on the row for masked display. */
export const SECRET_KEY_PREFIX = 'nij_sk_';

export interface MintSecretKeyInput {
  orgId: string;
  projectId: string | null;
  scope: 'org' | 'project';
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
  const token = `${SECRET_KEY_PREFIX}${generateToken(24)}`;
  const [key] = await db
    .insert(secretKeys)
    .values({
      orgId: input.orgId,
      projectId: input.projectId,
      scope: input.scope,
      name: input.name,
      tokenHash: hashToken(token),
      prefix: SECRET_KEY_PREFIX,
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
