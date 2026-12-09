# Contributing to the Nijam API

Thanks for taking the time. This is the API behind Nijam; the dashboard lives in
[`getnijam/web-app`](https://github.com/getnijam/web-app) and the files for running
your own instance in [`getnijam/nijam`](https://github.com/getnijam/nijam).

## Before you start

- For a bug, open an issue with what you did, what you expected and what happened.
- For a feature or a larger change, open an issue first so the approach can be agreed
  before you write code. Small fixes can go straight to a pull request.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Local setup

You need Node 22 (`nvm use`), a Postgres database and an S3-compatible bucket. For a
local bucket, run `docker compose up -d storage` in a clone of
[`getnijam/nijam`](https://github.com/getnijam/nijam).

```bash
npm install
cp .env.example .env
npm run db:migrate
npm run dev
```

The API listens on `http://localhost:8787`. The interactive reference is at `/docs`
and the OpenAPI document at `/openapi.json`. With no mailer configured, the link each
email would carry is written to the API log.

## Checks

```bash
npm run typecheck
npm run build
```

There is no test suite in this repository yet. Describe in the pull request how you
verified the change.

## Conventions

[`CLAUDE.md`](CLAUDE.md) is the source of truth for how this codebase is written, for
people and for coding agents alike. The ones that come up most:

- Every route uses `createRoute` with a stable `operationId`. The OpenAPI document is
  the contract the dashboard's client is generated from.
- Every error uses the envelope `{ error: { code, message, field?, details? } }`, with
  codes and copy in `src/lib/errors.ts`.
- Static top-level imports only, no dynamic `import()`.
- No personal data in logs: user and organization IDs only.
- Schema changes go through `npm run db:gen <name>`. Review the generated SQL, add
  the trailing newline, and keep a migration safe to run while the previous API
  version is still serving.
- No em dashes or en dashes anywhere, and every file ends with exactly one newline.
- New dependencies need a reason in the pull request.

## Pull requests

Keep a pull request to one change. Explain what it does and why, and note anything an
operator has to do when upgrading (a new variable, a migration that takes long).

By contributing you agree that your contribution is licensed under the
[MIT License](LICENSE).
