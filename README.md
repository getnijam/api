# nijam-api

Backend for **Nijam** — a Playwright test analytics platform. Hono + Drizzle + Neon Postgres.

License: BSL 1.1. See [`../plans/CLAUDE_API.md`](../plans/CLAUDE_API.md) for full conventions and [`../plans/AUTH_SPEC.md`](../plans/AUTH_SPEC.md) for the auth spec.

## Setup

```bash
pnpm install
cp .env.example .env   # fill in DATABASE_URL, RESEND_API_KEY, etc.
pnpm db:gen initial    # generate the migration from the schema
pnpm db:migrate        # apply it to your Neon database
pnpm dev               # start on http://localhost:8787
```

## Scripts

| Script | What it does |
|---|---|
| `pnpm dev` | Run with hot reload (tsx watch) |
| `pnpm build` | Compile to `dist/` |
| `pnpm start` | Run the compiled server |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm db:gen <name>` | Generate a Drizzle migration |
| `pnpm db:migrate` | Apply pending migrations |

## Auth endpoints

All under `/v1/auth`. Errors use the standard envelope (`{ error: { code, message, field?, details? } }`).

| Method | Path | Result |
|---|---|---|
| `POST` | `/signup` | `201 { user: { id, email } }` |
| `POST` | `/login` | `200 { user }` + `Set-Cookie: nijam_session` |
| `POST` | `/logout` | `204` |
| `POST` | `/verify-email` | `200 { verified: true }` |
| `POST` | `/resend-verification` | `204` (always — never leaks account existence) |
| `GET` | `/me` | `200 { user }` \| `401` |

The OpenAPI spec is served at `/openapi.json` and drives the frontend's Hey API codegen.

## Layout

```
src/
  index.ts            # app entry, CORS, rate limiters, route registration, error handlers
  db/
    client.ts         # Drizzle + Neon (serverless Pool — supports transactions)
    schema/auth.ts     # users, sessions, email_verification_tokens (+ relations)
  lib/                 # errors (envelope + codes), crypto, cookies, types, user
  middleware/          # require-auth, rate-limit
  services/            # email (Resend), verification token issuance
  routes/auth/         # one file per endpoint, registered via registerAuthRoutes()
```
