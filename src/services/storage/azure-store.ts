import {
  BlobServiceClient,
  StorageSharedKeyCredential,
  generateBlobSASQueryParameters,
  BlobSASPermissions,
} from '@azure/storage-blob';
import type { Readable } from 'node:stream';
import type { ObjectStore } from './types.js';

export type AzureStoreConfig = {
  // The blob container (`AZURE_STORAGE_CONTAINER`).
  container: string;
  accountName: string;
  accountKey: string;
  prefix?: string;
};

const UPLOAD_BUFFER_SIZE = 8 * 1024 * 1024; // 8 MiB blocks
const UPLOAD_CONCURRENCY = 5;

/**
 * An {@link ObjectStore} over Azure Blob Storage (`@azure/storage-blob`). Streams
 * uploads as block blobs, streams reads back, and presigns short-lived SAS read URLs
 * so the browser/trace viewer can fetch directly, matching the S3/GCS stores.
 */
export function createAzureStore(config: AzureStoreConfig): ObjectStore {
  const credential = new StorageSharedKeyCredential(config.accountName, config.accountKey);
  const service = new BlobServiceClient(
    `https://${config.accountName}.blob.core.windows.net`,
    credential,
  );
  const container = service.getContainerClient(config.container);
  const prefix = config.prefix ? config.prefix.replace(/\/$/, '') + '/' : '';
  const withPrefix = (key: string) => prefix + key;

  return {
    async putObject(opts: { key: string; body: Readable; contentType?: string }) {
      const blob = container.getBlockBlobClient(withPrefix(opts.key));
      await blob.uploadStream(opts.body, UPLOAD_BUFFER_SIZE, UPLOAD_CONCURRENCY, {
        blobHTTPHeaders: { blobContentType: opts.contentType ?? 'application/octet-stream' },
      });
    },

    async getObject(key: string) {
      const blob = container.getBlockBlobClient(withPrefix(key));
      try {
        const res = await blob.download();
        return {
          body: res.readableStreamBody as unknown as Readable,
          contentType: res.contentType,
          contentLength: res.contentLength,
        };
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async presignGet(
      key: string,
      opts: { expiresIn?: number; contentType?: string; disposition?: string } = {},
    ) {
      const blob = container.getBlockBlobClient(withPrefix(key));
      const sas = generateBlobSASQueryParameters(
        {
          containerName: config.container,
          blobName: withPrefix(key),
          permissions: BlobSASPermissions.parse('r'),
          expiresOn: new Date(Date.now() + (opts.expiresIn ?? 3600) * 1000),
          contentType: opts.contentType,
          contentDisposition: opts.disposition,
        },
        credential,
      ).toString();
      return `${blob.url}?${sas}`;
    },

    async deleteObject(key: string) {
      await container.getBlockBlobClient(withPrefix(key)).deleteIfExists();
    },

    async deleteObjects(keys: string[]) {
      if (keys.length === 0) return;
      // Delete concurrently and throw if any fail (callers treat cleanup as blocking,
      // matching the S3/GCS stores).
      const results = await Promise.allSettled(
        keys.map((k) => container.getBlockBlobClient(withPrefix(k)).deleteIfExists()),
      );
      const failed = results.filter((r) => r.status === 'rejected');
      if (failed.length > 0) {
        const first = failed[0] as PromiseRejectedResult;
        throw new Error(
          `Azure deleteObjects failed for ${failed.length} object(s): ${String(first.reason)}`,
        );
      }
    },

    async configureCors(origins: string[]) {
      // Azure CORS is set on the blob SERVICE, not the container. Read first so the
      // other service properties (logging, metrics) and existing rules are preserved.
      const props = await service.getProperties();
      const existing = props.cors ?? [];
      const allowed = new Set(
        existing
          .filter((rule) => rule.allowedMethods.split(',').includes('GET'))
          .flatMap((rule) => rule.allowedOrigins.split(',')),
      );
      if (allowed.has('*') || origins.every((origin) => allowed.has(origin))) return;
      props.cors = [
        ...existing,
        {
          allowedOrigins: origins.join(','),
          allowedMethods: 'GET,HEAD',
          allowedHeaders: '*',
          exposedHeaders: 'Content-Length,Content-Range,Content-Type,Accept-Ranges,ETag',
          maxAgeInSeconds: 3600,
        },
      ];
      await service.setProperties(props);
    },
  };
}

/** Azure surfaces a missing blob as a RestError with statusCode 404. */
function isNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'statusCode' in err &&
    (err as { statusCode: unknown }).statusCode === 404
  );
}
