import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetBucketCorsCommand,
  PutBucketCorsCommand,
} from '@aws-sdk/client-s3';
import type { CORSRule } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './types.js';

export type S3StoreConfig = {
  endpoint?: string;
  // The address browsers use for presigned links, when it differs from `endpoint` (for
  // example storage inside compose: the API reaches `http://storage:9000`, a browser
  // reaches `http://localhost:9000`). A presigned URL is signed for its host, so the
  // links are signed with a client that points here.
  publicEndpoint?: string;
  region?: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  // R2 and most S3-compatible endpoints want path-style addressing; AWS S3 proper
  // is happy with it too, so default true.
  forcePathStyle?: boolean;
  // Optional key prefix (`STORAGE_PREFIX`), to namespace under a shared bucket. Applied
  // transparently: callers pass logical keys, the store prepends/strips the prefix.
  prefix?: string;
};

/**
 * An {@link ObjectStore} over the S3 API. Serves AWS S3 proper, Cloudflare R2, MinIO
 * and any other S3-compatible endpoint (custom `endpoint` + path-style).
 */
export function createS3Store(config: S3StoreConfig): ObjectStore {
  const clientFor = (endpoint: string | undefined) =>
    new S3Client({
      region: config.region ?? 'auto',
      endpoint,
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  const s3 = clientFor(config.endpoint);
  // Presigning is offline (no request is made), so a second client costs nothing.
  const presigner = config.publicEndpoint ? clientFor(config.publicEndpoint) : s3;
  const bucket = config.bucket;
  const prefix = config.prefix ? config.prefix.replace(/\/$/, '') + '/' : '';
  const withPrefix = (key: string) => prefix + key;

  return {
    async putObject(opts: { key: string; body: Readable; contentType?: string }) {
      const upload = new Upload({
        client: s3,
        params: {
          Bucket: bucket,
          Key: withPrefix(opts.key),
          Body: opts.body,
          ContentType: opts.contentType ?? 'application/octet-stream',
        },
      });
      await upload.done();
    },

    async getObject(key: string) {
      try {
        const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: withPrefix(key) }));
        return {
          body: res.Body as Readable,
          contentType: res.ContentType,
          contentLength: res.ContentLength,
        };
      } catch (err) {
        if (err instanceof Error && (err.name === 'NoSuchKey' || err.name === 'NotFound')) return null;
        throw err;
      }
    },

    async presignGet(
      key: string,
      opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
    ) {
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: withPrefix(key),
        ResponseContentType: opts.contentType,
        ResponseContentDisposition: opts.disposition,
      });
      return getSignedUrl(presigner, command, { expiresIn: opts.expiresIn ?? 3600 });
    },

    async deleteObject(key: string) {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: withPrefix(key) }));
    },

    async deleteObjects(keys: string[]) {
      if (keys.length === 0) return;
      // Batches of 1000 (the S3 DeleteObjects cap). Throws if any object fails, so a
      // failure aborts the surrounding DB deletion (no orphaned objects once rows are gone).
      for (let i = 0; i < keys.length; i += 1000) {
        const chunk = keys.slice(i, i + 1000);
        const res = await s3.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: chunk.map((k) => ({ Key: withPrefix(k) })), Quiet: true },
          }),
        );
        if (res.Errors && res.Errors.length > 0) {
          const first = res.Errors[0];
          throw new Error(
            `S3 deleteObjects failed for ${res.Errors.length} object(s): ${first?.Key ?? '?'}, ${first?.Message ?? 'unknown'}`,
          );
        }
      }
    },

    async configureCors(origins: string[]) {
      let existing: CORSRule[] = [];
      try {
        const current = await s3.send(new GetBucketCorsCommand({ Bucket: bucket }));
        existing = current.CORSRules ?? [];
      } catch (err) {
        // Some S3-compatible servers (MinIO, for one) have no per-bucket CORS API and
        // answer CORS themselves.
        if (err instanceof Error && err.name === 'NotImplemented') return;
        // No policy yet is the normal first-boot state; anything else is a real failure.
        if (!(err instanceof Error) || err.name !== 'NoSuchCORSConfiguration') throw err;
      }
      const allowed = new Set(
        existing
          .filter((rule) => (rule.AllowedMethods ?? []).includes('GET'))
          .flatMap((rule) => rule.AllowedOrigins ?? []),
      );
      if (allowed.has('*') || origins.every((origin) => allowed.has(origin))) return;
      await s3.send(
        new PutBucketCorsCommand({
          Bucket: bucket,
          CORSConfiguration: {
            CORSRules: [
              ...existing,
              {
                AllowedOrigins: origins,
                AllowedMethods: ['GET', 'HEAD'],
                AllowedHeaders: ['*'],
                ExposeHeaders: [
                  'Content-Length',
                  'Content-Range',
                  'Content-Type',
                  'Accept-Ranges',
                  'ETag',
                ],
                MaxAgeSeconds: 3600,
              },
            ],
          },
        }),
      );
    },
  };
}
