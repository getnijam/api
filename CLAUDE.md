# Nijam API — Claude instructions

Backend for **Nijam**, a Playwright test-analytics platform ("Sentry for Playwright"). Solo project, heavy AI assistance. Optimize for clarity, type safety, and a clean public API over cleverness. Ship v0.1 fast; resist scope creep.

> The `../plans/` folder is the v0.1 roadmap and is **temporary** (removed after v0.1). This file is the durable source of truth for the API repo — keep it current.

## Stack (locked — ask before changing)
- **Runtime**: Node.js 22 (`.nvmrc` → `22.22.3`; `nvm use`). Global `fetch`/`WebSocket` assumed.
- **Language**: TypeScript, strict, `verbatimModuleSyntax` (use `import type` for types).
- **Framework**: Hono + `@hono/zod-openapi` (`OpenAPIHono`).
- **ORM/DB**: Drizzle + Neon Postgres via `@neondatabase/serverless` **Pool** (`drizzle-orm/neon-serverless`) — chosen over neon-http because auth/verify flows use interactive transactions.
- **Validation**: Zod (via `@hono/zod-openapi`).
- **Auth hashing**: argon2id via `@node-rs/argon2` (never bcrypt).
- **Email**: Resend.
- **Object storage**: Cloudflare R2 (S3 API) via `@aws-sdk/client-s3` + `@aws-sdk/lib-storage`.
- **Rate limiting**: `hono-rate-limiter` (in-memory; resets on redeploy — acceptable).
- **Docs**: Scalar at `/docs`; spec at `/openapi.json` (drives frontend Hey API codegen — the spec IS the contract).
- **License**: BSL 1.1.

## Layout
```
src/
  index.ts            # app entry: CORS, rate limiters, route registration, error handlers, serve
  lib/                # load-env, errors (envelope+codes), crypto, cookies, types (AppEnv), user
  db/{client.ts, schema/, migrations/}
  middleware/         # require-auth (session cookie)
  services/           # email, verification, password-reset, storage (R2)
  routes/<domain>/    # auth/, runs/ — each file exports registerXxx(app); domain index.ts barrels them
```
New routes live in `src/routes/<domain>/`, are registered via a `registerXxx(app)` barrel, and called from `src/index.ts`.

## Conventions
- **Every route** uses `createRoute({ method, path, operationId, tags, summary, request, responses })` + `app.openapi(route, handler)`. Always set a stable `operationId` (it names the generated frontend client fn). Handlers are **functional**, never classes.
- **Error envelope (mandatory)**: every error is `{ error: { code, message, field?, details? } }`. Build it with `apiError(code, opts)` / throw `HttpError`; codes + user-facing copy live in `src/lib/errors.ts`. The frontend renders `error.message` directly — no translation layer. Add a code only for a UI-distinct case.
- Zod failures auto-map to `VALIDATION_FAILED` via the app `defaultHook`; `app.onError` renders `HttpError`/`INTERNAL_ERROR`; `app.notFound` → `NOT_FOUND`. Don't add try/catch that swallows errors — let the global handler manage.
- **DB**: `uuid().primaryKey().defaultRandom()`, snake_case columns, `timestamp` (UTC, no tz), FKs cascade on delete, explicit `relations()`. Event timestamps from client payloads have no default. **Token columns store sha256 hashes** (`hashToken`), never raw values.
- **Sessions**: cookie `nijam_session`, 30-day, `HttpOnly; Secure(prod); SameSite=Lax; Path=/`. Raw token in cookie, hash in `sessions.token_hash`. `requireAuth` middleware sets `c.var.user`/`session`.
- **Naming**: files kebab-case; fns/vars camelCase; types PascalCase; tables snake_case plural; paths kebab-case; env SCREAMING_SNAKE_CASE.

## Current data model & scope (v0.1)
- Tables: `users`, `sessions`, `email_verification_tokens`, `password_reset_tokens`, `oauth_accounts`, `orgs`, `org_members`, `org_invitations`, `projects`, `secret_keys`, `runs`, `test_executions`, `test_attachments`, `slack_integrations`, `project_slack_settings`, `github_installations`, `project_github_settings`.
- **Social login (Google/GitHub OAuth).** Auth stays **in-house** — OAuth is hand-rolled (Authorization-Code flow on `fetch`, no SDK), mirroring the Slack integration. **Email is the identity key**: `oauth_accounts` (unique `(provider, provider_user_id)`) links a provider login to a user; on login we match by **verified** email, else create a user. `users.password_hash` is **nullable** (OAuth-only users set one later via password reset). Two plain (non-OpenAPI) routes — `GET /v1/auth/oauth/:provider/{start,callback}` — drive a top-level browser redirect; the callback verifies an HMAC-signed `state` (`services/oauth-state.ts`), resolves the user (`services/oauth-login.ts`), and sets the session cookie (`services/session.ts`, shared with password login). Lazy config (`services/oauth-config.ts`) → unset = inert (start route redirects `/login?oauthError=unavailable`).
- **Orgs own everything.** A `project` belongs to an org; access is via `org_members` (flat — every member has every permission, no roles). Read endpoints are session-authed and scoped to the caller's org membership (404 for non-members, anti-enumeration).
- **Ingest auth = secret keys.** `POST /v1/runs`, `POST …/executions`, `POST …/:eid/artifacts/:kind` are guarded by `requireIngestKey` — the reporter sends `Authorization: Bearer <secret key>`; the raw token is sha256-hashed and matched against `secret_keys.token_hash`. A key is org- or project-scoped (`keyAllowsProject` in `services/secret-keys.ts`); a key outside the run's scope gets the resource's own 404. Keys come in **two strictly separated kinds** (`secret_keys.kind`, migration 0023): **ingest** (`nij_sk_…`) authenticates the upload routes via `requireIngestKey` and can **never read** — so a leaked CI key exposes no data; **read** (`nij_rk_…`) authenticates the data-read routes (`GET /v1/projects`, runs list/detail/tests, artifact URLs, test detail, flaky list) via `requireReadAccess` (session cookie **or** read key; scoping in `services/read-access.ts`; built for the MCP server), can **never write**, and is **always org-scoped** (creation rejects project scope). Wrong-kind keys get 401 `INGEST_KEY_REQUIRED`/`READ_KEY_REQUIRED`. Neither kind has settings/management access (orgs, members, keys, integrations, project CRUD stay session-only) or deletes; pre-split keys defaulted to `'ingest'`; the cleartext is shown once at creation, only the hash is stored.
- An **attachment** (trace/screenshot/video) belongs to a **test_execution** (one attempt); streamed to R2 under `artifacts/<runId>/<executionId>/<attachmentId>`, per-kind size caps, key/size stored on `test_attachments`. Traces open in the external Playwright viewer via an on-demand 15-min presigned URL.

## Build & migrations
- Two tsconfigs: `tsconfig.json` (editor + `typecheck`, `noEmit`, includes `src` + `drizzle.config.ts`, no `rootDir`) and `tsconfig.build.json` (`rootDir: src`, `outDir: dist`). `build` = `tsc -p tsconfig.build.json`; `start` = `node dist/index.js`.
- Migrations: `npm run db:gen <name>` → review the SQL → commit → `npm run db:migrate`.
- `.env` is loaded by `src/lib/load-env.ts` (`process.loadEnvFile`, resolved relative to the file) — imported first in `index.ts` and at the top of `drizzle.config.ts`.

## Env vars
`DATABASE_URL` (required to boot) · `RESEND_API_KEY` + `EMAIL_FROM` (verification/reset emails; sender must be a Resend-verified domain) · `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`/`R2_BUCKET`/`R2_ENDPOINT` (trace storage; R2 client is lazy so these are needed only when a trace is uploaded) · `WEB_URL` (CORS + email links) · `PORT` (default 8787) · `NODE_ENV`.
- **Billing**: `BILLING_ENFORCED` (`'true'` makes the Free test/seat caps actually return 402; default off = count usage, never reject — the per-user org cap is always on regardless) · `POLAR_ACCESS_TOKEN`/`POLAR_SERVER` (`sandbox`|`production`)/`POLAR_PRODUCT_ID`/`POLAR_WEBHOOK_SECRET` (Polar checkout/portal/webhook; the Polar client is lazy — unset = checkout/portal return 503 `BILLING_NOT_CONFIGURED`, the rest of the app is unaffected).
- **Status checks** (Better Stack status page): `STATUS_CHECK_TOKEN` — gates the deep service-check probes at `GET /v1/status` (aggregate) + `/v1/status/{auth,ingest,mcp,user-management}` (`routes/status/`; `mcp` exercises the read-key read path that the MCP server uses). Unset = endpoints inert (503 `disabled`). Each probe runs a synthetic end-to-end exercise of that subsystem (real DB + crypto paths) inside a transaction that is **always rolled back** — nothing persists, no emails send. Plain Hono routes (like `/health`), **not** in the OpenAPI spec/frontend client. The Better Stack monitor sends the token via `Authorization: Bearer <token>` (also accepts `X-Status-Token` or `?token=`); 200 = healthy, 503 = a step failed.
- **Error monitoring — Better Stack (via the Sentry SDK)**: `SENTRY_DSN` (the API's own Better Stack source, separate from the web app's) — unset = **no init, no events** · `SENTRY_TRACES_SAMPLE_RATE` (default `0.1`) · optional `SENTRY_RELEASE`. Inits only under `npm start` (prod); `dev` (`tsx watch`) never loads `instrument.ts`, so local dev is a no-op. Init lives in `src/lib/instrument.ts`, loaded **first** via the `start` script's `node --import ./dist/lib/instrument.js …` so HTTP/DB auto-instrumentation hooks; **`dev` (`tsx watch`) never loads it → local dev is a no-op**. `sendDefaultPii:false` + a `beforeSend` strips cookies/auth headers/bodies. `app.onError` reports only **unhandled** exceptions (expected `HttpError`s aren't sent); soft-fail `console.error('[nijam] … failed')` sites also `Sentry.captureException(err)` so silent storage/Polar/email failures surface.
- **Slack** (integrations): `SLACK_CLIENT_ID`/`SLACK_CLIENT_SECRET` (OAuth app) · `SLACK_TOKEN_ENCRYPTION_KEY` (32-byte base64; AES-256-GCM for the bot token at rest — `lib/crypto.ts` `encryptSecret`/`decryptSecret`) · `API_PUBLIC_URL` (builds the OAuth redirect_uri). All lazy via `getSlackConfig()` — unset = `503 SLACK_NOT_CONFIGURED`, feature inert. The bot token is **never** returned to a client or logged (serializers in `routes/integrations/schemas.ts` omit it). The OAuth callback (`GET /v1/integrations/slack/callback`) is the **only unauthenticated route**; CSRF-guarded by an HMAC-signed `state` (`services/slack-state.ts`) that's re-asserted as an org admin. Notifications dispatch on run finalize (`services/slack-dispatch.ts`) and are **soft-fail** (never affect ingestion; a failure flips the integration to `error` + Sentry).
- **GitHub** (integrations — PR checks + sticky comments): `GITHUB_APP_ID` · `GITHUB_APP_SLUG` (builds the install URL) · `GITHUB_APP_PRIVATE_KEY` (PEM; `\n` escapes accepted) · reuses `API_PUBLIC_URL` (the app's Setup URL). All lazy via `getGitHubConfig()` — unset = `503 GITHUB_NOT_CONFIGURED`, feature inert. **No stored secret**: the official `octokit` SDK's `App` (`services/github-app.ts`) signs the app JWT and mints/caches per-installation tokens — we just ask it for an installation-scoped Octokit (`getInstallationOctokit`); REST calls go through `octokit.rest.*` (`services/github-api.ts`). One `github_installations` row per org (installation id + account + behaviour toggles; no token), plus per-project `project_github_settings` (enabled + branch allow-list). The App **setup callback** (`GET /v1/integrations/github/setup`) is unauthenticated — CSRF-guarded by an HMAC-signed `state` (`services/github-state.ts`, key derived from the app private key) re-asserted as org admin. Dispatch is **soft-fail** like Slack: an in-progress Checks-API run is posted when a run starts on a PR (`dispatchRunStarted` from `create-run`), and the conclusion (green = pass/flaky, red = fail) + a sticky PR comment are posted on finalize (`dispatchRunFinalized`, beside the Slack dispatch in `run-completion`). The check run id + comment id are stored on `runs` so the same check/comment is updated, not duplicated.
- **Social login** (Google/GitHub OAuth): `GOOGLE_OAUTH_CLIENT_ID`/`GOOGLE_OAUTH_CLIENT_SECRET` · `GITHUB_OAUTH_CLIENT_ID`/`GITHUB_OAUTH_CLIENT_SECRET` (OAuth apps) · `OAUTH_STATE_SECRET` (HMAC-signs the CSRF `state`) · reuses `API_PUBLIC_URL` (redirect_uri `…/v1/auth/oauth/{provider}/callback`) + `WEB_URL` (post-login bounce). All lazy via `services/oauth-config.ts` — unset = feature inert (the start route redirects back to `/login?oauthError=unavailable`, never a raw 503 to a navigating browser).

## Guard rails — do NOT
- ❌ **Dynamically `import()` anything — static top-level imports only.** If a module has import-time side effects (asserting env, building a client), make it side-effect-free and lazy-init inside its functions (memoized), as `services/storage.ts` does with `getR2()`.
- ❌ Switch framework (Hono locked) · use Prisma (Drizzle only) · use bcrypt (argon2id only) · BetterAuth/Lucia (auth is in-house).
- ❌ Store raw tokens — always sha256 first. ❌ Reveal account existence in errors (`INVALID_CREDENTIALS` for unknown email + wrong password alike).
- ❌ Introduce Redis / a job queue / microservices — Postgres only, monolith. ❌ Use S3 — R2 only.
- ❌ Swallow errors in local try/catch. ❌ Add deps without confirming necessity. ❌ Write tests in v0.1 unless critical.
- ❌ **Ternary hell** — never nest ternaries (`a ? b : c ? d : e`, or a ternary inside a branch); one `cond ? a : b` level max. Use a lookup object, an early-return helper, or `if`/`else`. ❌ **IIFEs** (`(() => { … })()`) — name the function and call it.
- ❌ Change the error-envelope shape, stack choices, or these guard rails without asking.
