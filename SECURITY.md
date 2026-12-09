# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately, either way:

- On GitHub: the **Security** tab of this repository, then **Report a vulnerability**.
- By email: support@nijam.dev, with "Security" in the subject.

Include what you found, how to reproduce it, and which version or commit you tested.
You will get a reply within a few days. Once a fix is released, the report is
credited in the release notes unless you prefer otherwise.

## Scope

This repository is the Nijam API. The same policy covers the other `getnijam`
repositories (the dashboard, the reporters, the MCP server and the deploy repo).

Problems in a self-hosted instance that come from its own configuration (an open
database port, a public storage bucket, a weak `SECRET_ENCRYPTION_KEY`) are the
operator's to fix, but a report is still welcome if the defaults or the docs led
there.

## Supported versions

Fixes land on `main` and ship in the next image (`ghcr.io/getnijam/api`). There are
no long-lived release branches: run the latest image.
