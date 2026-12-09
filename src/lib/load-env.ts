// Load .env into process.env for local dev. Imported first, before any module
// that reads process.env (e.g. the db client). No-op in production, where the
// host or container injects env vars directly and no .env file exists.
try {
  process.loadEnvFile();
} catch {
  // No .env file present, rely on the real environment.
}
