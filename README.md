# Nijam API

The backend of [Nijam](https://nijam.dev), an open source test reporting platform for
Playwright, Vitest and pytest: every run, failure, trace and flaky test in one place.

Hono, Drizzle and Postgres. MIT licensed.

- **Run your own instance:** start from [`getnijam/nijam`](https://github.com/getnijam/nijam).
  It holds the compose file, the example configuration and the deploy guide. This
  repository is the source of the `ghcr.io/getnijam/api` image it runs.
- **Documentation:** [docs.nijam.dev](https://docs.nijam.dev), with self-hosting at
  [docs.nijam.dev/self-hosting/deploy](https://docs.nijam.dev/self-hosting/deploy/).
- **Dashboard:** [`getnijam/web-app`](https://github.com/getnijam/web-app).

## Develop

You need Node 22 (`nvm use`), a Postgres database (14 or newer) and an S3-compatible
bucket. For a local one, run `docker compose up -d storage` in a clone of
[`getnijam/nijam`](https://github.com/getnijam/nijam): it serves the bucket `nijam` on
`http://localhost:9000`.

```bash
npm install
cp .env.example .env   # set DATABASE_URL and the storage variables
npm run db:migrate     # create the schema
npm run dev            # http://localhost:8787
```

The interactive API reference is at `http://localhost:8787/docs` and the OpenAPI
document at `/openapi.json`. The dashboard's client is generated from that document,
so the spec is the contract.

With no mailer configured, emails are not sent: the link each one would carry
(verification, password reset, invitation) is written to the API log.

| Script | What it does |
|---|---|
| `npm run dev` | Run with hot reload (`tsx watch`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Compile to `dist/` and copy the migrations next to it |
| `npm start` | Run the compiled server |
| `npm run db:gen <name>` | Generate a migration from the schema |
| `npm run db:migrate` | Apply pending migrations |

## Configuration

Everything is configured through environment variables. [`.env.example`](.env.example)
lists them all with comments, and the
[configuration reference](https://docs.nijam.dev/self-hosting/configuration/) explains
each one. The short version:

| Area | Variables |
|---|---|
| Required | `DATABASE_URL`, `WEB_URL`, `API_PUBLIC_URL`, and the storage variables |
| Storage | `STORAGE_PROVIDER` (`s3`, `gcs`, `azure`) and that provider's variables |
| Email | `SMTP_HOST` and friends, or `RESEND_API_KEY` where SMTP is blocked, or neither (links go to the log). `EMAIL_FROM` with either |
| Limits | `MAX_TESTS_PER_MONTH`, `MAX_ORGS_PER_USER`, `SIGNUP_DISABLED`. Unset means no limit |
| Single sign-on | `SSO_ISSUER_URL`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, plus optional `SSO_ENFORCED`, `SSO_AUTO_JOIN_ORG_ID`, `SSO_PROVIDER_NAME` |
| Sign-in and integrations | Google, GitHub, Slack, the GitHub App and GitLab, each inert until set |

There are no plans and nothing to pay for. The only limits are the optional variables
above, which is how the hosted sandbox on nijam.dev caps usage.

A malformed value stops the API at boot with a message that names the variable.

## Run with Docker

```bash
docker build -t nijam-api .
docker run --env-file .env -p 8787:8787 nijam-api
```

The image runs migrations on every boot, so upgrading is pulling the new image and
restarting. `GET /health` is the health check.

## Project layout

```
src/
  index.ts        app entry: config check, migrations, CORS, routes, error handlers
  lib/            env parsing, limits, single sign-on config, errors, crypto, cookies
  db/             client, schema, migrations
  middleware/     session and key authentication, request logging
  services/       storage, email, usage, sign-in flows, integrations
  routes/<area>/  one file per endpoint, registered from index.ts
```

[`ARCHITECTURE.md`](ARCHITECTURE.md) has the full picture with diagrams.
[`CLAUDE.md`](CLAUDE.md) holds the conventions.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). The license covers the code, not the Nijam name or logo: see [TRADEMARKS.md](TRADEMARKS.md).
