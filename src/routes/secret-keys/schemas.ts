import { z } from '@hono/zod-openapi';
import type { Project, SecretKey } from '../../db/schema/index.js';

export const SecretKeyScope = z.enum(['org', 'project']);
// 'ingest' = CI uploads only (can never read); 'read' = MCP/integration reads
// only (can never write). Strictly separated so a leaked CI key exposes no data.
export const SecretKeyKind = z.enum(['ingest', 'read']);

export const CreateSecretKeyBody = z
  .object({
    name: z.string().min(1).max(80),
    scope: SecretKeyScope,
    // Pre-split clients don't send it; they were always minting ingest keys.
    kind: SecretKeyKind.default('ingest'),
    // Required iff scope === 'project'; must be omitted for org scope.
    projectId: z.string().uuid().optional(),
  })
  .refine((d) => (d.scope === 'project' ? !!d.projectId : !d.projectId), {
    message: 'Select a project for a project-scoped key.',
    path: ['projectId'],
  })
  // Read keys are deliberately org-wide: MCP agents resolve "my project" via
  // get_projects, so per-project read keys would only fragment that bootstrap.
  .refine((d) => d.kind !== 'read' || d.scope === 'org', {
    message: 'Read keys are always org-scoped.',
    path: ['scope'],
  })
  .openapi('CreateSecretKeyBody');

// The target project, embedded on a project-scoped key for the scope chip.
// null when org-scoped OR the project was deleted (scope still reads 'project').
const SecretKeyProject = z.object({
  id: z.string().uuid(),
  name: z.string(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
});

const secretKeyFields = {
  id: z.string().uuid(),
  name: z.string(),
  scope: SecretKeyScope,
  kind: SecretKeyKind,
  prefix: z.string(),
  last4: z.string(),
  project: SecretKeyProject.nullable(),
  createdAt: z.string().datetime(),
  lastUsedAt: z.string().datetime().nullable(),
};

export const SecretKeySummary = z.object(secretKeyFields).openapi('SecretKeySummary');

/** Create response = the masked summary **plus** the cleartext token, shown once. */
export const SecretKeyCreatedResponse = z
  .object({ ...secretKeyFields, token: z.string() })
  .openapi('SecretKeyCreatedResponse');

export const SecretKeyListResponse = z
  .object({ keys: z.array(SecretKeySummary) })
  .openapi('SecretKeyListResponse');

export const OkResponse = z.object({ ok: z.literal(true) }).openapi('SecretKeyDeletedResponse');

/** DB row (+ its project relation) → response shape. Never exposes the token hash. */
export function serializeSecretKey(
  key: SecretKey,
  project: Project | null,
): z.infer<typeof SecretKeySummary> {
  return {
    id: key.id,
    name: key.name,
    scope: key.scope as z.infer<typeof SecretKeyScope>,
    kind: key.kind,
    prefix: key.prefix,
    last4: key.last4,
    project:
      key.scope === 'project' && project
        ? { id: project.id, name: project.name, icon: project.icon, color: project.color }
        : null,
    createdAt: key.createdAt.toISOString(),
    lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
  };
}
