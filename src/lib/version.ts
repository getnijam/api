import { readFileSync } from 'node:fs';

// The API's version, as written in package.json. A release tag must match it
// (`.github/workflows/docker-publish.yml` checks), so the image, the tag and the
// OpenAPI document all say the same thing. `../../package.json` is the repo root both
// from `src/lib/` (dev) and from `dist/lib/` (the image copies package.json to /app).
function readVersion(): string {
  const raw = readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
  return (JSON.parse(raw) as { version: string }).version;
}

export const APP_VERSION = readVersion();
