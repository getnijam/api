// One-time R2 bucket setup: allow the Playwright trace viewer (and the web app)
// to fetch presigned artifact URLs cross-origin. The trace viewer reads trace
// bytes via fetch(), which is CORS-enforced; inline <img>/<video> don't need this.
//
// NOTE: PutBucketCors needs an R2 S3 token with **Admin Read & Write** (bucket
// settings), not the object-only token used at runtime. Either point R2_* at an
// admin token before running, or paste the equivalent policy into the Cloudflare
// dashboard (R2 → bucket → Settings → CORS Policy).
//
// Re-runnable (PutBucketCors replaces the whole policy). Run:
//   npx tsx scripts/setup-r2-cors.ts
import '../src/lib/load-env.js';
import { S3Client, PutBucketCorsCommand, GetBucketCorsCommand } from '@aws-sdk/client-s3';

const required = ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_ENDPOINT'];
const missing = required.filter((k) => !process.env[k]);
if (missing.length) throw new Error(`Missing R2 env vars: ${missing.join(', ')}`);

const Bucket = process.env.R2_BUCKET!;
const s3 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT!,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID!,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
  },
});

const allowedOrigins = ['https://trace.playwright.dev'];
if (process.env.WEB_URL) allowedOrigins.push(process.env.WEB_URL.replace(/\/+$/, ''));

await s3.send(
  new PutBucketCorsCommand({
    Bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: allowedOrigins,
          AllowedMethods: ['GET', 'HEAD'],
          AllowedHeaders: ['*'],
          ExposeHeaders: ['Content-Length', 'Content-Range', 'Content-Type', 'Accept-Ranges', 'ETag'],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  }),
);

const current = await s3.send(new GetBucketCorsCommand({ Bucket }));
console.log(`CORS policy set on "${Bucket}":`);
console.log(JSON.stringify(current.CORSRules, null, 2));
