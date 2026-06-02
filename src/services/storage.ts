import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';

type R2 = { s3: S3Client; bucket: string };
let r2: R2 | null = null;

/**
 * Lazily build the R2 client on first use (memoized). Kept out of module scope
 * so importing this file has no side effects — the server boots without R2 set,
 * and a missing config surfaces only when a trace is actually uploaded.
 */
function getR2(): R2 {
  if (r2) return r2;
  const missing = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT'].filter(
    (k) => !process.env[k],
  );
  if (missing.length) {
    throw new Error(`Missing R2 env vars: ${missing.join(', ')}`);
  }
  // Cloudflare R2 speaks the S3 API. region 'auto' + path-style addressing.
  const s3 = new S3Client({
    region: 'auto',
    endpoint: process.env.R2_ENDPOINT!,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID!,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
    },
  });
  r2 = { s3, bucket: process.env.R2_BUCKET! };
  return r2;
}

/** Object key for an execution artifact: artifacts/<runId>/<executionId>/<attachmentId> */
export function artifactKey(runId: string, executionId: string, attachmentId: string): string {
  return `artifacts/${runId}/${executionId}/${attachmentId}`;
}

/**
 * Presign a short-lived GET URL so a private artifact can be loaded directly by
 * the browser (`<img>`/`<video>` inline, trace as a download) — a cross-origin
 * `<img>` can't carry our SameSite=Lax session cookie, so we hand out a signed URL.
 */
export async function presignGet(
  key: string,
  opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
): Promise<string> {
  const { s3, bucket } = getR2();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    ResponseContentType: opts.contentType,
    ResponseContentDisposition: opts.disposition,
  });
  return getSignedUrl(s3, command, { expiresIn: opts.expiresIn ?? 3600 });
}

/** Object key for an org logo. */
export function orgLogoKey(orgId: string): string {
  return `org-logos/${orgId}`;
}

/** Object key for a user's avatar. */
export function userAvatarKey(userId: string): string {
  return `user-avatars/${userId}`;
}

/** Stream any body to R2. lib-storage handles multipart; memory stays O(1). */
export async function putObject(opts: {
  key: string;
  body: Readable;
  contentType?: string;
}): Promise<void> {
  const { s3, bucket } = getR2();
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket,
      Key: opts.key,
      Body: opts.body,
      ContentType: opts.contentType ?? 'application/octet-stream',
    },
  });
  await upload.done();
}

/** Fetch an object stream + content type from R2; null when the key is missing. */
export async function getObject(
  key: string,
): Promise<{ body: Readable; contentType?: string; contentLength?: number } | null> {
  const { s3, bucket } = getR2();
  try {
    const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    return {
      body: res.Body as Readable,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
    };
  } catch (err) {
    if (err instanceof Error && (err.name === 'NoSuchKey' || err.name === 'NotFound')) return null;
    throw err;
  }
}

/** Delete an object from R2 (no-op if already gone). */
export async function deleteObject(key: string): Promise<void> {
  const { s3, bucket } = getR2();
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/**
 * Delete many objects from R2 in batches of 1000 (the S3 DeleteObjects cap).
 * **Throws** if any object fails to delete — callers treat R2 cleanup as
 * blocking, so a failure aborts the surrounding DB deletion (no orphaned
 * objects once the rows are gone). Deleting a missing key is a no-op (idempotent).
 */
export async function deleteObjects(keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const { s3, bucket } = getR2();
  for (let i = 0; i < keys.length; i += 1000) {
    const chunk = keys.slice(i, i + 1000);
    const res = await s3.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
      }),
    );
    if (res.Errors && res.Errors.length > 0) {
      const first = res.Errors[0];
      throw new Error(
        `R2 deleteObjects failed for ${res.Errors.length} object(s): ${first?.Key ?? '?'} — ${first?.Message ?? 'unknown'}`,
      );
    }
  }
}
