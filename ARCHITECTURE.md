# Nijam, Architecture & UI⇄API Integration

> "Sentry for Playwright." Open source (MIT) test-analytics platform across three codebases:
> **`api`** (Hono + Drizzle + Postgres),
> **`web-app`** (React 19 SPA + Vite + TanStack),
> **`pw-reporter`** (`@nijam/pw-reporter`, the CI uploader on npm; the pytest and Vitest reporters speak
> the same ingest API).
>
> The same code runs two ways. **Self-hosted**: Docker Compose from
> [`getnijam/nijam`](https://github.com/getnijam/nijam), which runs the images `ghcr.io/getnijam/api`
> and `ghcr.io/getnijam/web-app` next to Postgres and an S3-compatible storage server. **Hosted sandbox**: nijam.dev (web on
> Vercel · `www.nijam.dev`, API on Railway · `api.nijam.dev`), configured through the same env
> variables as any other instance. Nothing in the product is paid: an instance has one database and
> one object store, and its only limits are three optional env variables (`MAX_TESTS_PER_MONTH`,
> `MAX_ORGS_PER_USER`, `SIGNUP_DISABLED`), where unset means unlimited and open.
>
> Snapshot as of 2026-12-09. The dashboard covers run history & detail, a per-spec **file view** with
> traces/screenshots/videos, a **test explorer** (every distinct test's latest status), per-test
> **detail** with inline source + run history, **flaky-test** tracking (with a per-project **flakiness
> trend**) and test **quarantine**, **two org roles** (admin/member), **email/password + Google/GitHub
> social login** (in-house auth, merge by verified email, optional TOTP two-factor), optional
> instance-wide **single sign-on** (one OIDC provider from env), destructive **deletes** (run / project
> / org, each with object-store cleanup), three CI-facing **integrations**, **Slack notifications**
> (per-org workspace OAuth), a **GitHub App** (PR status checks + sticky PR comments) and **GitLab**
> (commit statuses + sticky merge-request notes), all with per-project mute/branch routing, and a
> per-org **usage** page that counts test results against the instance limit. A separate **Starlight
> docs site** (`docs.nijam.dev`) documents the reporters, concepts, integrations, and self-hosting.
> Diagrams are Mermaid; render in VS Code (Markdown Preview Mermaid extension) or on GitHub.

## Contents
1. [System context & deployment](#1-system-context--deployment)
2. [Request lifecycle & middleware](#2-request-lifecycle--middleware)
3. [API surface map (by domain + auth)](#3-api-surface-map)
4. [Data model (ER)](#4-data-model)
5. [UI ⇄ API integration pipeline](#5-ui--api-integration-pipeline)
6. [Frontend routes → endpoints](#6-frontend-routes--endpoints)
7. [Sequence: auth & session](#7-sequence-auth--session)
8. [Sequence: reporter ingest](#8-sequence-reporter-ingest)
9. [Sequence: trace viewing](#9-sequence-trace-viewing)
10. [Limits & usage](#10-limits--usage)
11. [Sequence: Slack connect & dispatch](#11-sequence-slack-connect--dispatch)
12. [Sequence: GitHub connect & dispatch](#12-sequence-github-connect--dispatch)

---

## 1. System context & deployment

Three clients (browser SPA, CI reporter, external trace viewer), two app tiers (the static web app and
the Node API), and a small set of backing services that are **all chosen through the API's env**: one
Postgres database, one object store, an email transport and, optionally, an OIDC provider for single
sign-on. Note the browser and the trace viewer fetch the **object store directly** via short-lived
presigned URLs, bytes never proxy through the API on read.

```mermaid
flowchart LR
  subgraph clients["Clients"]
    browser["Browser, React SPA user"]
    ci["CI runner + reporter (@nijam/pw-reporter, pytest, Vitest)"]
    viewer["trace.playwright.dev (external viewer)"]
  end

  subgraph webtier["Web tier · image ghcr.io/getnijam/web-app (Vercel on nijam.dev)"]
    web["Static SPA (Vite build, SPA rewrite)"]
  end

  subgraph apitier["API tier · image ghcr.io/getnijam/api (Railway on nijam.dev)"]
    api["Hono API, Node 22, OpenAPIHono"]
  end

  subgraph backing["Backing services (from the API env)"]
    pg[("Postgres, Drizzle + node-postgres Pool (any Postgres, Neon on nijam.dev)")]
    obj[("Object store, artifacts / avatars / logos (S3 API: R2 on nijam.dev, Versity S3 Gateway in Docker Compose, AWS S3, or GCS / Azure Blob)")]
    mail["Email, SMTP or Resend (neither set = the link goes to the API log)"]
    oidc["OIDC provider, optional single sign-on (any issuer with discovery)"]
  end

  subgraph thirdparty["Optional integrations"]
    slack["Slack, workspace OAuth + chat.postMessage"]
    github["GitHub App, checks + PR comments (octokit, JWT → installation token)"]
    gitlab["GitLab, OAuth + commit statuses + merge-request notes"]
  end

  subgraph ops["Build & deploy"]
    compose["Docker Compose from getnijam/nijam (db, storage, api, web)"]
    gh["GitHub repos: api, web-app"]
    gha["GitHub Actions, db-migrate (nijam.dev)"]
  end

  browser -->|HTTPS static| web
  web -->|"fetch · credentials:include · API origin"| api
  ci -->|"ingest · Authorization: Bearer secret key"| api
  browser -->|"presigned GET img/video"| obj
  viewer -->|"presigned GET trace.zip (bucket CORS)"| obj
  api -->|"queries + migrations on boot"| pg
  api -->|"put / get / presign / delete"| obj
  api --> mail
  browser -->|"sign in at the provider"| oidc
  api -->|"discovery, token exchange, userinfo"| oidc
  browser -->|"install (OAuth authorize)"| slack
  slack -->|"redirect → /integrations/slack/callback"| api
  api -->|"chat.postMessage (bot token, AES-GCM at rest)"| slack
  browser -->|"install (GitHub App)"| github
  github -->|"redirect → /integrations/github/setup"| api
  api -->|"checks.create / issues.createComment (installation token, minted on demand)"| github
  browser -->|"connect (OAuth authorize)"| gitlab
  gitlab -->|"redirect → /integrations/gitlab/callback"| api
  api -->|"commit status / merge-request note (OAuth tokens, AES-GCM at rest)"| gitlab
  compose -->|"self-hosted: runs the published images"| apitier
  compose -->|"self-hosted: runs the published images"| webtier
  gh -->|"push main (nijam.dev)"| gha
  gha -->|drizzle-kit migrate| pg
  gh -->|"auto-deploy (nijam.dev)"| webtier
  gh -->|"auto-deploy (nijam.dev)"| apitier

  classDef store fill:#eef2ff,stroke:#6366f1,color:#312e81;
  class pg,obj store;
```

**Two ways to run it.** *Self-hosted*: clone [`getnijam/nijam`](https://github.com/getnijam/nijam),
copy `.env.example` to `.env`, and `docker compose up -d`. Compose starts four services, `db` (Postgres),
`storage` (Versity S3 Gateway), `api` (port 8787) and `web` (port 3000), from the published images
`ghcr.io/getnijam/api` (built from this repo's `Dockerfile` by `.github/workflows/docker-publish.yml`)
and `ghcr.io/getnijam/web-app`. The API applies pending migrations on every production boot (§2), so
moving to a new version is `docker compose pull` then `docker compose up -d`. *Hosted sandbox*:
nijam.dev deploys the same repos to Vercel (web) and Railway (API), backed by Neon, R2 and Resend, and
sets the limit variables described in §10. Single sign-on is not configured there.

**Storage and email are env choices.** `STORAGE_PROVIDER` picks the one object store of the instance:
`s3` (the default, any S3 API: AWS S3, Cloudflare R2, MinIO), `gcs` or `azure`
(`services/storage.ts` + `services/storage/*-store.ts`). An unknown provider or a missing variable stops
the boot. `services/email.ts` picks the first transport that is configured: SMTP (`SMTP_HOST` and friends, via
nodemailer), else Resend's HTTP API (`RESEND_API_KEY`, for hosts that block outbound SMTP), else
log-only, where nothing is sent and the link the email would carry (verification, password reset,
invitation) is written to the API log. `EMAIL_FROM` is required with either mailer.

**Cross-cutting facts.** The dashboard and the API share a registrable domain (`nijam.dev` on the hosted
instance; a self-hosted pair needs the same, or both on localhost) → session cookie is `SameSite=Lax`
(still cross-**origin**, so CORS allows exactly `WEB_URL`). **Preview deployments** (Vercel PR previews
on the hosted instance) are the exception: when `PREVIEW_ORIGIN_REGEX` matches the request `Origin`, CORS
echoes that origin too **and** the cookie is issued `SameSite=None; Secure` for that response, a preview
is cross-**site** (a different registrable domain), so `Lax` wouldn't ride along; everything else stays
`Lax` (`lib/origins.ts` + `lib/cookies.ts` agree on what counts as a preview origin). The bucket is
**private**; the only public read path for an artifact is a presigned URL (`S3_PUBLIC_ENDPOINT` sets the
address browsers use when it differs from the one the API uses, as with the bundled storage inside Compose). The hosted
build inlines `VITE_API_URL` at SPA **build** time; the published web image reads `API_PUBLIC_URL` at
runtime, so one image serves any domain. A separate **Starlight docs site** (its own repo) builds to
static HTML and deploys to `docs.nijam.dev` as an independent Vercel project.

---

## 2. Request lifecycle & middleware

Every API request flows through CORS → request log → (optional rate limit) → an auth gate → zod
validation → handler → services → stores. The auth gate is route middleware, so it runs before the zod
validators. Errors always render the envelope `{ error: { code, message, field?, details? } }`.

```mermaid
flowchart TD
  req["HTTPS request"] --> cors["CORS, origin=WEB_URL (or a PREVIEW_ORIGIN_REGEX match), credentials=true"]
  cors --> rlog["request log (Pino child + request id)"]
  rlog --> rl{"rate-limited path? (signup/login/resend/forgot)"}
  rl -->|yes| rlmw["hono-rate-limiter (in-memory)"] --> route
  rl -->|no| route["OpenAPIHono route match"]
  route --> gate{"auth gate"}

  gate -->|public| zod
  gate -->|"requireAuth"| sess["cookie nijam_session → sha256 → sessions row → c.user"]
  gate -->|"requireIngestKey"| key["Bearer token → sha256 → secret_keys row (kind=ingest) → c.secretKey"]
  gate -->|"requireReadAccess"| rkey["Bearer read key (kind=read) when sent, else the session cookie"]
  sess -->|miss/expired| u401["401 UNAUTHORIZED / SESSION_EXPIRED"]
  key -->|miss| i401["401 INGEST_UNAUTHORIZED / INGEST_KEY_REQUIRED"]
  rkey -->|miss| r401["401 UNAUTHORIZED / READ_KEY_REQUIRED"]
  sess --> zod{"zod request valid?"}
  key --> zod
  rkey --> zod
  zod -->|no| verr["defaultHook → 400 VALIDATION_FAILED"]
  zod -->|yes| handler["route handler"]

  handler -.->|"instance limit reached (§10)"| lim["402 USAGE_LIMIT_REACHED · 403 ORG_LIMIT_REACHED · 403 SIGNUP_DISABLED"]
  handler --> svc["services/*, org, secret-keys, run-detail, usage, storage, email, verification, sso-login"]
  svc --> db[("Postgres (Drizzle)")]
  svc --> obj[("Object store (presign / put / get / delete)")]
  svc --> mail["Email (SMTP / Resend / log)"]
  handler --> ok["2xx JSON (zod-typed response)"]
  handler -.->|throw HttpError| oerr["app.onError → error envelope"]

  classDef err fill:#fee2e2,stroke:#dc2626,color:#7f1d1d;
  class verr,u401,i401,r401,lim,oerr err;
```

**Boot sequence** (`src/index.ts`, `services/instance.ts`). In order: (1)
`assertInstanceConfig()` reads the limits, storage, mailer and single sign-on settings, and a malformed
or partial value (a `ConfigError`) exits with a message that names the variable; (2) pending migrations
are applied when `shouldMigrateOnBoot()` says so (`src/db/migrate.ts`: on in production, off under
`npm run dev`, `MIGRATE_ON_BOOT=true|false` overrides either), in one transaction under a
transaction-scoped Postgres advisory lock, so concurrent boots take turns and it also works behind a
connection pooler; (3) a log line warns when `SSO_AUTO_JOIN_ORG_ID` names an org that does not
exist (sign-in keeps working, nobody is added); (4) the server listens; (5) in production only, a
best-effort **additive** bucket CORS update lets `trace.playwright.dev` and the dashboard origin fetch
artifacts (it never removes a rule, and a failure is just a warning in the log).

**Database.** `src/db/client.ts` is a `pg` (node-postgres) `Pool` wrapped by `drizzle-orm/node-postgres`,
so any Postgres works from its connection string (`DATABASE_URL`); Neon is simply what the hosted
instance uses. There is one database per instance: `getDataDb(orgId)` (`src/db/data-db.ts`) always
returns that one `db`, and `getArtifactStore(orgId)` (`services/storage.ts`) always returns the
instance store.

---

## 3. API surface map

Every endpoint, grouped by OpenAPI tag and **colour-coded by auth**:
🟢 public · 🔵 session cookie (`requireAuth`) · 🟠 ingest secret key (`requireIngestKey`) · 🟣 session
cookie or read key (`requireReadAccess`). Within the 🔵 set, managing people, org settings, integrations
and quarantine, and every destructive delete, are **admin-only** (`assertOrgAdmin`), see the access model
below. `operationId` is what drives the generated frontend client; routes marked "plain" are browser
redirects or binary serves that stay out of the OpenAPI spec.

```mermaid
flowchart TB
  subgraph inst["instance"]
    n_instance["GET /v1/instance · getInstance"]
  end

  subgraph auth["auth, sign-in"]
    a_signup["POST /v1/auth/signup · signup (403 SIGNUP_DISABLED when sign-up is off)"]
    a_login["POST /v1/auth/login · login"]
    a_login2fa["POST /v1/auth/login/2fa · verifyLogin2fa"]
    a_verify["POST /v1/auth/verify-email · verifyEmail"]
    a_resend["POST /v1/auth/resend-verification · resendVerification"]
    a_forgot["POST /v1/auth/forgot-password · forgotPassword"]
    a_reset["POST /v1/auth/reset-password · resetPassword"]
    a_oauthstart["GET /v1/auth/oauth/:provider/start · (plain redirect)"]
    a_oauthcb["GET /v1/auth/oauth/:provider/callback · (plain redirect)"]
    a_oauthlink["GET /v1/auth/oauth/:provider/link · (plain redirect)"]
    a_ssostart["GET /v1/auth/sso/start · (plain redirect, 404 when single sign-on is off)"]
    a_ssocb["GET /v1/auth/sso/callback · (plain redirect, 404 when single sign-on is off)"]
    a_logout["POST /v1/auth/logout · logout"]
  end

  subgraph me["auth, current user"]
    a_me["GET /v1/auth/me · getMe"]
    a_updme["PATCH /v1/auth/me · updateMe"]
    a_delme["DELETE /v1/auth/me · deleteMe"]
    a_deletable["GET /v1/auth/me/deletability · getMyDeletability"]
    a_password["PUT /v1/auth/me/password · updateMyPassword"]
    a_lastorg["PUT /v1/auth/me/last-org · setMyLastOrg"]
    a_oauthlist["GET /v1/auth/me/oauth · listMyOAuthAccounts"]
    a_oauthunlink["DELETE /v1/auth/me/oauth/:provider · unlinkMyOAuthAccount"]
    a_myorgs["GET /v1/auth/me/organizations · listMyOrganizations"]
    a_myinv["GET /v1/auth/me/invitations · listMyInvitations"]
    a_myinvacc["POST /v1/auth/me/invitations/:invitationId/accept · acceptMyInvitation"]
    a_myinvrej["POST /v1/auth/me/invitations/:invitationId/reject · rejectMyInvitation"]
    a_totpsetup["POST /v1/auth/me/totp/setup · setupMyTotp"]
    a_totpon["POST /v1/auth/me/totp/enable · enableMyTotp"]
    a_totpoff["POST /v1/auth/me/totp/disable · disableMyTotp"]
    a_totpcodes["POST /v1/auth/me/totp/backup-codes · regenerateMyBackupCodes"]
    a_avup["POST /v1/auth/me/avatar · uploadMyAvatar"]
    a_avdel["DELETE /v1/auth/me/avatar · deleteMyAvatar"]
    s_avatar["GET /v1/users/:userId/avatar · (plain serve)"]
  end

  subgraph orgs["orgs & invitations"]
    o_list["GET /v1/orgs · listOrgs"]
    o_create["POST /v1/orgs · createOrg (403 ORG_LIMIT_REACHED at MAX_ORGS_PER_USER)"]
    o_get["GET /v1/orgs/:orgId · getOrg"]
    o_update["PATCH /v1/orgs/:orgId · updateOrg ⚑admin"]
    o_delete["DELETE /v1/orgs/:orgId · deleteOrg ⚑admin"]
    o_logoup["POST /v1/orgs/:orgId/logo · uploadOrgLogo ⚑admin"]
    o_logodel["DELETE /v1/orgs/:orgId/logo · deleteOrgLogo ⚑admin"]
    s_logo["GET /v1/orgs/:orgId/logo · (plain serve)"]
    o_usage["GET /v1/orgs/:orgId/usage · getOrgUsage"]
    o_members["GET /v1/orgs/:orgId/members · listOrgMembers"]
    o_rmmember["DELETE /v1/orgs/:orgId/members/:userId · removeOrgMember ⚑admin"]
    o_rolechg["PATCH /v1/orgs/:orgId/members/:userId · updateOrgMemberRole ⚑admin"]
    o_leave["POST /v1/orgs/:orgId/leave · leaveOrg"]
    o_invlist["GET /v1/orgs/:orgId/invitations · listOrgInvitations"]
    o_invcreate["POST /v1/orgs/:orgId/invitations · createOrgInvitation ⚑admin"]
    o_invrevoke["DELETE /v1/orgs/:orgId/invitations/:invitationId · revokeOrgInvitation ⚑admin"]
    i_preview["GET /v1/invitations/:token · previewInvitation"]
    i_accept["POST /v1/invitations/:token/accept · acceptInvitation"]
  end

  subgraph projects["projects"]
    p_create["POST /v1/orgs/:orgId/projects · createProject"]
    p_list["GET /v1/orgs/:orgId/projects · listOrgProjects"]
    p_access["GET /v1/projects · listAccessibleProjects"]
    p_get["GET /v1/projects/:id · getProject"]
    p_update["PATCH /v1/projects/:id · updateProject"]
    p_delete["DELETE /v1/projects/:id · deleteProject ⚑admin"]
    p_tests["GET /v1/projects/:projectId/tests · listProjectTests"]
    p_test["GET /v1/projects/:projectId/tests/:testId · getProjectTest"]
    p_flaky["GET /v1/projects/:projectId/flaky-tests · listProjectFlakyTests"]
    p_failing["GET /v1/projects/:projectId/failing-tests · listProjectFailingTests"]
    p_flakytrend["GET /v1/projects/:projectId/flaky-trend · getProjectFlakyTrend"]
    p_qlist["GET /v1/projects/:projectId/quarantine · listProjectQuarantine"]
    p_qadd["POST /v1/projects/:projectId/quarantine · addProjectQuarantine ⚑admin"]
    p_qdel["DELETE /v1/projects/:projectId/quarantine/:testId · removeProjectQuarantine ⚑admin"]
  end

  subgraph keys["secret-keys"]
    k_list["GET /v1/orgs/:orgId/secret-keys · listSecretKeys"]
    k_create["POST /v1/orgs/:orgId/secret-keys · createSecretKey"]
    k_delete["DELETE /v1/orgs/:orgId/secret-keys/:keyId · deleteSecretKey"]
  end

  subgraph runsR["runs, read (dashboard + read keys)"]
    r_list["GET /v1/projects/:projectId/runs · listProjectRuns"]
    r_filters["GET /v1/projects/:projectId/runs/filters · getProjectRunFilters"]
    r_get["GET /v1/runs/:id · getRun"]
    r_location["GET /v1/runs/:id/location · getRunLocation"]
    r_timeline["GET /v1/runs/:id/timeline · getRunTimeline"]
    r_delete["DELETE /v1/runs/:id · deleteRun ⚑admin"]
    r_filetests["GET /v1/runs/:runId/tests · getRunFileTests"]
    r_source["GET /v1/runs/:runId/source · getRunSource"]
    r_arturl["GET /v1/runs/:runId/attachments/:attachmentId/url · getArtifactUrl"]
  end

  subgraph runsI["runs, ingest (reporter)"]
    r_create["POST /v1/runs · createRun"]
    r_plan["POST /v1/runs/:id/plan · planRun"]
    r_exec["POST /v1/runs/:id/executions · createExecutions (402 USAGE_LIMIT_REACHED at MAX_TESTS_PER_MONTH)"]
    r_artifact["POST /v1/runs/:id/executions/:eid/artifacts/:kind · uploadArtifact"]
    r_uploadsrc["POST /v1/runs/:id/source · uploadRunSource"]
    r_finalize["PATCH /v1/runs/:id · finalizeRun"]
    r_complete["POST /v1/runs/complete · completeRun"]
    r_failed["GET /v1/projects/:projectId/failed-tests · getFailedTests (identifiers only)"]
  end

  subgraph integ["integrations (Slack + GitHub + GitLab)"]
    g_cb["GET /v1/integrations/slack/callback · (OAuth callback redirect)"]
    g_get["GET /v1/orgs/:orgId/integrations/slack · getOrgSlackIntegration"]
    g_install["POST /v1/orgs/:orgId/integrations/slack/install · installOrgSlack ⚑admin"]
    g_update["PATCH /v1/orgs/:orgId/integrations/slack · updateOrgSlackIntegration ⚑admin"]
    g_disc["DELETE /v1/orgs/:orgId/integrations/slack · disconnectOrgSlack ⚑admin"]
    g_chan["GET /v1/orgs/:orgId/integrations/slack/channels · listOrgSlackChannels ⚑admin"]
    g_test["POST /v1/orgs/:orgId/integrations/slack/test · testOrgSlack ⚑admin"]
    g_pget["GET /v1/projects/:projectId/integrations/slack · getProjectSlackSettings"]
    g_pput["PUT /v1/projects/:projectId/integrations/slack · updateProjectSlackSettings ⚑admin"]
    gh_cb["GET /v1/integrations/github/setup · (App setup redirect)"]
    gh_get["GET /v1/orgs/:orgId/integrations/github · getOrgGithubIntegration"]
    gh_install["POST /v1/orgs/:orgId/integrations/github/install · installOrgGithub ⚑admin"]
    gh_update["PATCH /v1/orgs/:orgId/integrations/github · updateOrgGithubIntegration ⚑admin"]
    gh_disc["DELETE /v1/orgs/:orgId/integrations/github · disconnectOrgGithub ⚑admin"]
    gh_repos["GET /v1/orgs/:orgId/integrations/github/repos · listOrgGithubRepos ⚑admin"]
    gh_pget["GET /v1/projects/:projectId/integrations/github · getProjectGithubSettings"]
    gh_pput["PUT /v1/projects/:projectId/integrations/github · updateProjectGithubSettings ⚑admin"]
    gl_cb["GET /v1/integrations/gitlab/callback · (OAuth callback redirect)"]
    gl_get["GET /v1/orgs/:orgId/integrations/gitlab · getOrgGitlabIntegration"]
    gl_install["POST /v1/orgs/:orgId/integrations/gitlab/install · installOrgGitlab ⚑admin"]
    gl_update["PATCH /v1/orgs/:orgId/integrations/gitlab · updateOrgGitlabIntegration ⚑admin"]
    gl_disc["DELETE /v1/orgs/:orgId/integrations/gitlab · disconnectOrgGitlab ⚑admin"]
    gl_projects["GET /v1/orgs/:orgId/integrations/gitlab/projects · listOrgGitlabProjects ⚑admin"]
    gl_pget["GET /v1/projects/:projectId/integrations/gitlab · getProjectGitlabSettings"]
    gl_pput["PUT /v1/projects/:projectId/integrations/gitlab · updateProjectGitlabSettings ⚑admin"]
  end

  subgraph misc["feedback & internal"]
    f_create["POST /v1/feedback · createFeedback"]
    x_imp["POST /v1/internal/impersonate · startImpersonation (internal users only, else 404)"]
    x_impstop["POST /v1/internal/impersonate/stop · stopImpersonation"]
  end

  classDef pub fill:#dcfce7,stroke:#16a34a,color:#14532d;
  classDef sess fill:#dbeafe,stroke:#2563eb,color:#1e3a8a;
  classDef ingest fill:#ffedd5,stroke:#ea580c,color:#7c2d12;
  classDef readkey fill:#f3e8ff,stroke:#9333ea,color:#581c87;

  class n_instance,a_signup,a_login,a_login2fa,a_verify,a_resend,a_forgot,a_reset,a_oauthstart,a_oauthcb,a_ssostart,a_ssocb,s_avatar,s_logo,i_preview,g_cb,gh_cb,gl_cb pub;
  class a_oauthlink,a_logout,a_me,a_updme,a_delme,a_deletable,a_password,a_lastorg,a_oauthlist,a_oauthunlink,a_myorgs,a_myinv,a_myinvacc,a_myinvrej,a_totpsetup,a_totpon,a_totpoff,a_totpcodes,a_avup,a_avdel,o_list,o_create,o_get,o_update,o_delete,o_logoup,o_logodel,o_usage,o_members,o_rmmember,o_rolechg,o_leave,o_invlist,o_invcreate,o_invrevoke,i_accept,p_create,p_list,p_get,p_update,p_delete,p_tests,p_flakytrend,p_qlist,p_qadd,p_qdel,k_list,k_create,k_delete,r_filters,r_delete,r_source,g_get,g_install,g_update,g_disc,g_chan,g_test,g_pget,g_pput,gh_get,gh_install,gh_update,gh_disc,gh_repos,gh_pget,gh_pput,gl_get,gl_install,gl_update,gl_disc,gl_projects,gl_pget,gl_pput,f_create,x_imp,x_impstop sess;
  class r_create,r_plan,r_exec,r_artifact,r_uploadsrc,r_finalize,r_complete,r_failed ingest;
  class p_access,p_test,p_flaky,p_failing,r_list,r_get,r_location,r_timeline,r_filetests,r_arturl readkey;
```

Operational routes sit outside the spec and the generated client: `GET /health`, `GET /openapi.json`,
`GET /docs` (Scalar reference), and the token-gated probes `GET /v1/status` and
`GET /v1/status/{auth,ingest,mcp,user-management}` (`STATUS_CHECK_TOKEN`, inert with a 503 when unset).

**Access model.** Reads are scoped by **org membership** (`assertOrgMember` / `getMembership` /
`findProjectForMember`); non-members get a 404 (anti-enumeration). **Two roles** sit on top: **members** do
the test-analytics work (view everything, including usage; create/edit projects & runs; manage secret
keys), while **admins** (`assertOrgAdmin` → 403 `FORBIDDEN`) manage people (invite / remove / change-role /
revoke), org settings (update / logo), integrations, test quarantine, and every **destructive delete**
(run, project, org). An org always keeps ≥ 1 admin (`LAST_ADMIN`); the creator is seeded as admin.
`getOrg`/`listOrgs` return the caller's `role` so the UI mirrors the gating. Secret keys come in two
strictly separated kinds (`secret_keys.kind`). **Ingest keys** (`nij_sk_…`) are scoped by the key's
org/project via `keyAllowsProject`; a mismatch returns the resource's own 404. They are otherwise
**write-only**, with **one deliberate exception**: `getFailedTests`
(`GET /v1/projects/:projectId/failed-tests`) is ingest-key authed and returns **only failed-test
identifiers** (testId/file/line/title) for a `ciRunId`'s prior run, so CI can re-run just the failures with
the key it already holds (no traces or other data leak). **Read keys** (`nij_rk_…`, always org-scoped) are
the mirror image: they open the 🟣 read routes through `requireReadAccess` (a Bearer header wins when
present, otherwise the session cookie is used) and can never write. A key of the wrong kind gets 401
`INGEST_KEY_REQUIRED` / `READ_KEY_REQUIRED`. Routes that change credentials, membership or keys, or delete
an account or org, also carry `blockImpersonation` (403 `IMPERSONATION_FORBIDDEN` inside an internal
impersonation session). **Slack** follows the same model: reads
(`getOrgSlackIntegration`, `getProjectSlackSettings`) are member-visible, every mutation is admin-only, and
the **OAuth callback is the one public route**, CSRF-guarded by an HMAC-signed `state` re-asserted as an
org admin. The bot token is **never** serialized to a client. **GitHub** mirrors this exactly (reads
member-visible, mutations admin-only, the **App setup callback** the lone public route, an HMAC `state`
re-asserted as admin), but stores **no secret at all**: it's a GitHub **App**, so per-installation tokens
are minted on demand from the app private key and never persisted. **GitLab** has the same shape with an
OAuth callback as its public route; its access and refresh tokens are AES-256-GCM encrypted at rest.

**Instance limits are not roles.** `createOrg` answers 403 `ORG_LIMIT_REACHED` once the caller has created
`MAX_ORGS_PER_USER` orgs, `createExecutions` answers 402 `USAGE_LIMIT_REACHED` once the org is at
`MAX_TESTS_PER_MONTH`, and `signup` answers 403 `SIGNUP_DISABLED` when sign-up is turned off (§7, §10).
They apply to every org and account on the instance alike, and with the variables unset none of these
checks runs.

---

## 4. Data model

Thirty-four tables in `src/db/schema/*.ts`, all in the **one Postgres database of the instance**: the
twenty-eight diagrammed below, three id-to-org lookup tables and three legacy tables (see the note under
the diagram). **Social login** adds `oauth_accounts` (a user's linked Google/GitHub identities,
unique on `(provider, provider_user_id)`) and makes `users.password_hash` **nullable**, email is the
identity key, so an OAuth login links to the existing user with the same **verified** email (or creates
one). **Single sign-on** adds `sso_identities`, unique on `(issuer, sub)` (the OIDC issuer from
`SSO_ISSUER_URL` plus the provider's subject), which also remembers the org a person was auto-joined to,
so that happens once (§7). **Two-factor** adds `user_totp_secrets` (the secret is AES-256-GCM encrypted),
`user_totp_backup_codes` (hashed, single use) and the short-lived `two_factor_challenges`. Orgs own
everything; access is via the `org_members` join, which carries a **role** (`admin`/`member`),
`org_invitations` carries the role to apply on accept. `orgs` also carries `created_by_user_id` (what
`MAX_ORGS_PER_USER` counts) and `created_at` (the anchor of the usage cycle), and `org_usage_periods`
counts stored test results per org per monthly cycle, which is what `MAX_TESTS_PER_MONTH` is checked
against (§10). **Slack** adds two 1:1 tables: `slack_integrations` (one workspace per org; the bot token
is **AES-256-GCM encrypted** at rest, never the raw value) and `project_slack_settings` (per-project
channel override, mute, and the **branch allow-list**, empty = every branch). **GitHub** adds two more
1:1 tables: `github_installations` (one **GitHub App** installation per org, installation id + the
account it's on + the `postChecks`/`postComments` toggles; **no token is stored**, short-lived
installation tokens are minted on demand from the app private key) and `project_github_settings`
(per-project mute + branch allow-list, exactly like Slack's). **GitLab** mirrors that pair with
`gitlab_connections` (one OAuth connection per org, access and refresh tokens **AES-256-GCM encrypted**,
plus the `postStatuses`/`postComments` toggles) and `project_gitlab_settings`. `runs` already carried the
**PR coordinates** (`pr_number`, `repository`, set by the reporter from CI); GitHub posting adds
`github_check_run_id` and `github_comment_id`, and GitLab posting adds `gitlab_note_id`, so the same check
run and **sticky comment** are updated, never duplicated. **Quarantine** adds `quarantined_tests` (per
project, unique on `(project_id, test_id)`): a quarantined test still runs and records executions, its
failures just stop failing the run, and `runs.quarantined_failed` snapshots how many there were at
finalize. `secret_keys.kind` separates ingest keys from read keys. `impersonation_events` is the
append-only audit trail behind `sessions.impersonated_by`, and `feedback` holds in-product feedback.
Token columns store **sha256 hashes**, never raw values. Deletes cascade down the ownership tree;
object-store objects (artifacts, org logos) are purged **explicitly** on delete (batched,
abort-on-failure).

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ email_verification_tokens : has
  users ||--o{ password_reset_tokens : has
  users ||--o{ oauth_accounts : "linked logins"
  users ||--o{ sso_identities : "single sign-on logins"
  users ||--o| user_totp_secrets : "2FA secret (1:1)"
  users ||--o{ user_totp_backup_codes : has
  users ||--o{ two_factor_challenges : has
  users ||--o{ impersonation_events : "actor / target"
  users ||--o{ feedback : sends
  users ||--o{ org_members : "is"
  users ||--o{ orgs : "created_by (nullable)"
  orgs  ||--o{ org_members : "has"
  orgs  ||--o{ org_invitations : has
  orgs  ||--o{ org_usage_periods : "counts usage"
  orgs  ||--o{ sso_identities : "auto-joined (nullable)"
  users ||--o{ org_invitations : "invited_by (nullable)"
  orgs  ||--o{ projects : owns
  orgs  ||--o{ secret_keys : owns
  projects ||--o{ secret_keys : "scopes (nullable)"
  users ||--o{ secret_keys : "created_by (nullable)"
  projects ||--o{ runs : has
  projects ||--o{ quarantined_tests : quarantines
  runs ||--o{ test_executions : has
  runs ||--o{ spec_sources : "has (uploaded source)"
  test_executions ||--o{ test_attachments : has
  orgs ||--o| slack_integrations : "connects (1:1)"
  projects ||--o| project_slack_settings : "routes (1:1)"
  orgs ||--o| github_installations : "installs (1:1)"
  projects ||--o| project_github_settings : "routes (1:1)"
  orgs ||--o| gitlab_connections : "connects (1:1)"
  projects ||--o| project_gitlab_settings : "routes (1:1)"

  users {
    uuid id PK
    text email UK
    text passwordHash "nullable (OAuth or single sign-on only users)"
    timestamp emailVerifiedAt
    text avatarObjectKey
    timestamp totpEnabledAt "null = two-factor off"
    uuid lastOrgId "last opened org (no FK)"
    boolean isInternal "staff flag, set by hand in the database"
  }
  oauth_accounts {
    uuid id PK
    uuid userId FK
    text provider "google|github"
    text providerUserId "UK with provider"
    text email "verified at link time"
  }
  sso_identities {
    uuid id PK
    uuid userId FK
    text issuer "UK with sub (normalized SSO_ISSUER_URL)"
    text sub "the provider's subject"
    text email "as reported at link time"
    uuid autoJoinedOrgId FK "nullable, org last auto-joined to"
  }
  user_totp_secrets {
    uuid id PK
    uuid userId FK "UK (1 per user)"
    text secret "AES-256-GCM at rest"
    timestamp confirmedAt "null = setup pending"
  }
  user_totp_backup_codes {
    uuid id PK
    uuid userId FK
    text codeHash "sha256"
    timestamp usedAt "each code works once"
  }
  two_factor_challenges {
    uuid id PK
    uuid userId FK
    text tokenHash UK
    timestamp expiresAt
  }
  sessions {
    uuid id PK
    uuid userId FK
    text tokenHash UK
    timestamp expiresAt
    uuid impersonatedBy FK "nullable, impersonation sessions only"
  }
  impersonation_events {
    uuid id PK
    uuid actorUserId FK
    uuid targetUserId FK
    uuid sessionId FK "nullable"
    text reason
    timestamp startedAt
    timestamp endedAt
  }
  orgs {
    uuid id PK
    text name
    text logoObjectKey
    uuid createdByUserId FK "nullable (counted by MAX_ORGS_PER_USER)"
    timestamp createdAt "anchors the monthly usage cycle"
  }
  org_members {
    uuid id PK
    uuid orgId FK
    uuid userId FK
    text role "admin|member"
  }
  org_invitations {
    uuid id PK
    uuid orgId FK
    text email
    text role "admin|member"
    text tokenHash UK
    timestamp expiresAt
    timestamp acceptedAt
    timestamp rejectedAt
  }
  projects {
    uuid id PK
    uuid orgId FK
    text name
    text icon
    text color
    text testFramework "playwright|pytest|vitest (null = playwright)"
  }
  secret_keys {
    uuid id PK
    uuid orgId FK
    uuid projectId FK "nullable"
    text scope "org|project"
    text kind "ingest|read"
    text tokenHash UK
    text prefix
    text last4
    timestamp lastUsedAt
  }
  runs {
    uuid id PK
    uuid projectId FK
    text status
    boolean hadFailure
    text commitSha
    text branch
    int prNumber "nullable (set on PR runs)"
    text repository "owner/repo (nullable)"
    text githubCheckRunId "PR check, updated each run"
    text githubCommentId "sticky PR comment id"
    text gitlabNoteId "sticky merge-request note id"
    text groupKey "ciRunId#attempt (shard club)"
    int shardTotal
    int plannedTotal "planned suite size (planRun)"
    int ciRunAttempt "re-run attempt (UI clubbing by ciRunId)"
    boolean partialRerun "ran only the prior attempt's failed tests"
    int statTotal
    int statPassed "incl. flaky"
    int statFailed
    int statSkipped
    int statFlaky
    int quarantinedFailed "quarantined failures at finalize"
  }
  test_executions {
    uuid id PK
    uuid runId FK
    text testId
    text file
    text status
    int durationMs
    int retry
    int shardIndex
    int line "test.location.line"
  }
  test_attachments {
    uuid id PK
    uuid executionId FK
    text kind "trace|screenshot|video"
    text objectKey
    int sizeBytes
  }
  spec_sources {
    uuid id PK
    uuid runId FK
    text file
    text content "inline (not in the object store)"
    int sizeBytes
  }
  quarantined_tests {
    uuid id PK
    uuid projectId FK "UK with testId"
    text testId
    text file
    text title
    text reason
    uuid quarantinedByUserId FK "nullable"
  }
  org_usage_periods {
    uuid id PK
    uuid orgId FK "UK with periodStart"
    timestamp periodStart "cycle anchored on the org's creation day"
    timestamp periodEnd "when the cycle resets"
    int testResults "stored test results this cycle"
  }
  slack_integrations {
    uuid id PK
    uuid orgId FK "UK (1 per org)"
    text slackTeamId
    text botTokenEncrypted "AES-256-GCM at rest"
    text defaultChannelId
    text triggerMode "every|fail|failflaky|regression"
    text detailLevel "compact|full"
    text layout "classic|blockkit"
    text status "connected|error"
  }
  project_slack_settings {
    uuid id PK
    uuid projectId FK "UK (1 per project)"
    boolean enabled "false = muted"
    text channelId "null = inherit org default"
    text branches "string array allow-list; empty = all branches"
  }
  github_installations {
    uuid id PK
    uuid orgId FK "UK (1 per org)"
    text installationId "GitHub App install (no token stored)"
    text accountLogin
    text accountType "Organization|User"
    boolean postChecks "PR status check"
    boolean postComments "sticky PR comment"
    text status "connected|error"
  }
  project_github_settings {
    uuid id PK
    uuid projectId FK "UK (1 per project)"
    boolean enabled "false = muted"
    text branches "string array allow-list; empty = all branches"
  }
  gitlab_connections {
    uuid id PK
    uuid orgId FK "UK (1 per org)"
    text gitlabUserId
    text gitlabUsername
    text accessTokenEncrypted "AES-256-GCM at rest"
    text refreshTokenEncrypted "AES-256-GCM at rest"
    boolean postStatuses "commit status"
    boolean postComments "sticky merge-request note"
    text status "connected|error"
  }
  project_gitlab_settings {
    uuid id PK
    uuid projectId FK "UK (1 per project)"
    boolean enabled "false = muted"
    text branches "string array allow-list; empty = all branches"
  }
  feedback {
    uuid id PK
    uuid userId FK
    uuid orgId FK "nullable"
    text kind "bug|idea|other"
    text message
    jsonb context "page the note was sent from"
    text screenshotKey "object key, nullable"
  }
```

**Lookup and legacy tables (not diagrammed).** `project_locations`, `run_locations` and
`github_installation_owners` are small id-to-org maps, written with the row they index and removed with
it: `resolveOrgForProject` / `resolveOrgForRun` (`src/db/data-db.ts`) use the first two to find the owning
org of a bare project or run id on the flat routes, and the GitHub setup callback uses the third to
refuse an installation that another org already claimed. `org_byoc_configs`, `org_sso_connections` and
`org_domains` are **legacy**: nothing reads or writes them, and a later cleanup migration drops them,
together with a few unused columns on `orgs`, `org_usage_periods` and `sso_identities`.

---

## 5. UI ⇄ API integration pipeline

The **OpenAPI spec is the contract**. `gen:api` (manual) regenerates a typed client; pages never hand-write
`fetch`. At runtime, TanStack Query helpers wrap the generated SDK, which carries the session cookie.

```mermaid
flowchart LR
  subgraph build["Build time (manual: npm run gen:api)"]
    spec["api /openapi.json"]
    ots["@hey-api/openapi-ts"]
    gen["src/client/*, types.gen, sdk.gen, @tanstack/react-query.gen"]
    spec --> ots --> gen
  end

  subgraph runtime["Runtime (browser)"]
    page["Route component / dialog"]
    rq["useQuery(xxxOptions) · useMutation(xxxMutation) · xxxQueryKey"]
    sdk["@hey-api/client-fetch, baseUrl = apiBaseUrl(), credentials:include"]
    cookie["Cookie: nijam_session (HttpOnly, SameSite=Lax)"]
    err["error envelope → isApiError → form.setError / notify"]
    page --> rq --> sdk
    sdk -. attaches .-> cookie
    sdk -->|"HTTPS → API_PUBLIC_URL"| apinode["API"]
    apinode -->|2xx typed| rq
    apinode -->|"4xx {error}"| err
  end

  gen -. "imported by" .-> rq

  subgraph gates["Route gating"]
    beforeLoad["_authed/route.tsx beforeLoad → getMe (401 ⇒ redirect /login)"]
  end
  beforeLoad --> page
```

**Where the API is.** `apiBaseUrl()` (`web-app/src/lib/api-base.ts`) is the only reader. The web server
reads `API_PUBLIC_URL` from its environment when it starts and the root document publishes it to the
browser in an inline script (`window.__NIJAM_CONFIG__`), so one image works on any domain.
`VITE_API_URL`, inlined at build time, is the fallback (local dev, the Vercel build of nijam.dev).

**Conventions enforced** (`web-app/CLAUDE.md`): generated `*Options`/`*Mutation` only; `Flex`/`Grid`/`Text`
primitives; shadcn primitives; theme tokens (no arbitrary values); `notify` toasts; every query renders
loading/error/empty/data.

---

## 6. Frontend routes → endpoints

Which page/feature calls which `operationId`. Public auth routes on the left; the authed shell + org/project
contexts on the right. The **test explorer**, per-test **detail** (inline source + history), and
**flaky tests** pages are live.

```mermaid
flowchart LR
  subgraph pub["Public routes"]
    login["/login"] --> login_op["getInstance / login"]
    signup["/signup"] --> signup_op["signup"]
    verify["/verify"] --> verify_op["verifyEmail / resendVerification"]
    forgot["/forgot-password"] --> forgot_op["forgotPassword"]
    reset["/reset-password"] --> reset_op["resetPassword"]
    invite["/invite"] --> invite_op["previewInvitation / acceptInvitation"]
  end

  subgraph shell["Authed shell"]
    gate["_authed beforeLoad"] --> getMe
    sidebar["AppSidebar / OrgSwitcher"] --> listOrgs
    sidebar --> getProject
    sidebar --> logout
    topbar["TopBar breadcrumb"] --> getProject
    topbar --> getRun
    r_orgs["/orgs"] --> orgsops["listOrgs (canCreate) / createOrg / listMyInvitations"]
    usettings["/profile"] --> updateMe
    usettings --> avop["uploadMyAvatar / deleteMyAvatar"]
  end

  subgraph home["Org (home) context"]
    r_projects["/orgs/:id/projects"] --> listOrgProjects
    r_projects --> createProject
    r_orgset["/orgs/:id/settings"] --> orgops["getOrg / updateOrg / upload+deleteOrgLogo / deleteOrg"]
    r_users["/orgs/:id/settings/users"] --> userops["listOrgMembers / removeOrgMember / updateOrgMemberRole / list+create+revoke Invitation"]
    r_keys["/orgs/:id/keys"] --> keyops["listSecretKeys / createSecretKey / deleteSecretKey"]
    r_keys --> listOrgProjects
    r_usage["/orgs/:id/usage"] --> usageops["getOrgUsage / getInstance"]
    r_integ["/orgs/:id/integrations + /…/integrations/{slack,github,gitlab}"] --> integops["get/install/update/disconnect Org{Slack,Github,Gitlab} · listOrgSlackChannels / listOrgGithubRepos / testOrgSlack"]
  end

  subgraph proj["Project context"]
    r_runs["/…/runs"] --> runlist["listProjectRuns / getProjectRunFilters / deleteRun (⋮ menu, admin)"]
    r_run["/…/runs/:runId"] --> getRun
    r_file["/…/runs/:runId/file"] --> fileops["getRun / getRunFileTests / getArtifactUrl"]
    r_explorer["/…/explorer"] --> listProjectTests
    r_testdetail["/…/explorer/:testId"] --> tdops["getProjectTest / getRunSource / listProjectTests"]
    r_flaky["/…/flaky + /…/failing"] --> flakyops["listProjectFlakyTests / getProjectFlakyTrend"]
    r_pset["/…/settings"] --> pset["getProject / updateProject / deleteProject / get+updateProject{Slack,Github}Settings"]
  end
```

**Instance-aware pages.** The sign-in page reads the public `getInstance` before anyone is authenticated.
The response says whether single sign-on is on and how to label its button (the button itself is a plain
link to `GET /v1/auth/sso/start`, a browser redirect rather than a client call), whether it is enforced
(the API then refuses password and social sign-in), which social sign-in buttons work, and whether
sign-up is open. `/orgs` reads `canCreate` from `listOrgs` and turns "New organization" off once the
account has created as many as `MAX_ORGS_PER_USER` allows. `/orgs/:id/usage` shows
`getOrgUsage`: test results stored this cycle, the instance limit (or none), when the cycle resets, and
the member and pending-invitation counts. Org settings has two tabs, **General** and **Users**; there is
nothing to configure per org for single sign-on, storage or the database, because those belong to the
instance's env. On the hosted build (`VITE_NIJAM_CLOUD=true`) the public site also carries the marketing
pages, among them `/self-host`, which points to the deploy guide; any other build sends `/` straight to
sign-in.

**Role gating (UI).** `useOrgRole(orgId)` (reads `getOrg`'s `role`) hides admin-only controls from
members: the Users invite/remove/role-change actions, the org-settings form, integration
connect/disconnect & settings (Slack & GitHub, org- and project-level), and the Danger-zone deletes (org /
project / run). The API enforces the same with `assertOrgAdmin` (defence in depth). `getOrgUsage` is
member-visible, so the Usage page needs no role gate.

---

## 7. Sequence: auth & session

Email-verified signup → argon2id login → cookie-bearing requests. Tokens are emailed raw, stored hashed.
Two instance settings shape this flow, both from env and both visible to the web app through the public
`GET /v1/instance`: the **sign-up switch** and **single sign-on**.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser SPA
  participant A as API
  participant DB as Postgres
  participant M as Email (SMTP / Resend / log)

  B->>A: GET /v1/instance  (public)
  A-->>B: { limits, sso, signupOpen }
  B->>A: POST /v1/auth/signup {email,password,inviteToken?}
  Note over A: sign-up off and no valid inviteToken → 403 SIGNUP_DISABLED (first account excepted)
  A->>DB: insert user (argon2id hash), verification token (sha256)
  A->>M: send verify link (raw token)
  B->>A: POST /v1/auth/verify-email {token}
  A->>DB: match sha256(token) → set emailVerifiedAt
  B->>A: POST /v1/auth/login {email,password}
  A->>DB: lookup user, argon2.verify
  A->>DB: insert session (sha256(raw))
  A-->>B: Set-Cookie nijam_session (HttpOnly, Secure, SameSite=Lax)
  Note over B,A: subsequent calls send the cookie automatically
  B->>A: GET /v1/auth/me  (requireAuth)
  A->>DB: sha256(cookie) → session+user
  A-->>B: 200 { user }
```

**Sign-up switch.** `SIGNUP_DISABLED=true` closes self-registration: `POST /v1/auth/signup` answers 403
`SIGNUP_DISABLED`. Three ways in remain (`isSignupOpen()` in `lib/limits.ts`, `hasPendingInvitation` in
`services/org-invite.ts`). The **very first account** on an instance with no users can always be created,
so an operator can ship the final env file before the first boot. A **pending invitation** lets its
invitee through: on the sign-up form the `inviteToken` sent with `POST /v1/auth/signup` must belong to a
live invitation for that exact email, and on Google/GitHub sign-in any live invitation for the
provider-verified email counts (`services/oauth-login.ts`; without one the callback returns to
`/login?oauthError=signup_disabled`). **Single sign-on** can always create the account. Existing accounts
are untouched, and `GET /v1/instance` reports the outcome as `signupOpen`.

**Single sign-on is instance configuration.** One OIDC provider for the whole instance, read from env by
`lib/sso.ts`: `SSO_ISSUER_URL`, `SSO_CLIENT_ID` and `SSO_CLIENT_SECRET` (all three or none; unset means
off, a partial setup stops the boot). Everything else comes from the issuer's discovery document
(`services/oidc/`), so there are no provider-specific branches, no settings page and no per-org
connection. `SSO_PROVIDER_NAME` labels the button. `SSO_ENFORCED=true` turns off password and social
sign-in for the whole instance: `login` and `signup` answer 403 `SSO_ENFORCED`, and a Google/GitHub
callback forwards into the single sign-on flow. `SSO_AUTO_JOIN_ORG_ID` adds everyone who signs in through
the provider to one org as a `member`, once per person. The two routes are plain browser redirects
(`routes/auth/sso.ts`), and both answer 404 when single sign-on is off.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant I as OIDC provider
  participant DB as Postgres

  B->>A: GET /v1/auth/sso/start?next=…  (top-level navigation, no email parameter)
  A->>I: GET {SSO_ISSUER_URL}/.well-known/openid-configuration  (discovery, cached)
  A->>A: PKCE verifier + S256 challenge, encrypt state (AES-256-GCM, 10 min)
  A-->>B: 302 → provider authorize URL (scope openid email profile)
  B->>I: sign in at the provider
  I-->>B: 302 → /v1/auth/sso/callback?code&state
  B->>A: GET /v1/auth/sso/callback?code&state
  A->>A: decrypt + check state (tampered or expired → /login?ssoError=invalid)
  A->>I: token exchange (code + PKCE verifier), then userinfo → sub, email, name
  A->>DB: find sso_identities by (issuer, sub), else link the user with that email, else create a verified user
  opt SSO_AUTO_JOIN_ORG_ID set and this identity not yet joined to that org
    A->>DB: insert org_members (role member, existing membership kept) + stamp sso_identities.auto_joined_org_id
  end
  A->>DB: insert session (sha256(raw))
  A-->>B: Set-Cookie nijam_session, 302 → dashboard (the auto-join org's projects, or next)
```

**Identity and trust.** `sso_identities` is keyed by `(issuer, sub)` (migration
`0045_sso_identity_issuer.sql`), so a link belongs to the provider itself. `services/sso-login.ts`
resolves a sign-in in this order: an existing link, else an existing account with the same email (the
link is added), else a new user with the email marked verified and no password. The operator chose the
provider, so the email it reports is trusted as is, which means the issuer must be one that only the
operator's own people can sign in to. Auto-join is remembered on the identity row: a member an admin
later removes is not added again, and pointing the variable at another org adds everyone to the new
one, once. A missing auto-join org never blocks sign-in (it is logged at boot and at sign-in). The
`state` is AES-256-GCM encrypted (`services/sso-state.ts`) because it carries the PKCE verifier, which is
why single sign-on needs `SECRET_ENCRYPTION_KEY`. Operators register
`{API_PUBLIC_URL}/v1/auth/sso/callback` as the redirect URI, and `{API_PUBLIC_URL}/v1/auth/sso/start` is
the link to put on a provider's app tile.

---

## 8. Sequence: reporter ingest

`@nijam/pw-reporter` lifecycle. **Critical ordering** (learned the hard way): executions persist *before*
artifacts upload, spec source uploads next (opt-out, on by default), and finalize runs last. Every call
sends `Authorization: Bearer <secret key>`. The reporter is fail-soft, any step can fail without breaking CI.

```mermaid
sequenceDiagram
  autonumber
  participant R as pw-reporter (CI)
  participant A as API
  participant DB as Postgres
  participant S as Object store

  R->>A: onBegin · POST /v1/runs (Bearer key, shardIndex/shardTotal, ciRunId + attempt, branch/commitSha/prNumber/repository, CI-detected)
  A->>A: requireIngestKey → keyAllowsProject(project)
  A->>DB: INSERT … ON CONFLICT(project,group_key) DO NOTHING → get-or-create one run
  Note over R,A: every matrix shard converges on the SAME runId (clubbing)
  A-->>R: 201 { id, url }
  Note over A: fresh insert on a PR → dispatchRunStarted → GitHub in-progress check (fire-and-forget, soft-fail, §12)

  Note over R: onTestEnd → buffer execution + queue artifact tasks (no network yet)

  R->>A: onEnd · POST /runs/:id/executions (drain buffer, shardIndex)
  Note over A: MAX_TESTS_PER_MONTH set and the org already at it → 402 USAGE_LIMIT_REACHED, nothing stored (§10)
  A->>DB: upsert executions (idempotent on client id, stamped shard_index)
  A->>DB: org_usage_periods.test_results += newly stored rows (counted with or without a limit)
  loop each buffered artifact
    R->>A: POST /runs/:id/executions/:eid/artifacts/:kind (stream)
    A->>S: putObject(artifactKey), size-capped streaming
    A->>DB: insert test_attachments row
  end
  opt uploadSource (on by default)
    R->>A: onEnd · POST /v1/runs/:id/source { file, content }, each unique spec file, ≤256 KB
    A->>DB: INSERT spec_sources ON CONFLICT(run, file) DO NOTHING
  end
  R->>A: PATCH /v1/runs/:id (finalizeRun · requireIngestKey, shardIndex)
  A->>DB: add shard to shards_reported set
  Note over A,DB: stays 'running' until every shard reports
  A->>DB: last shard → derive stats from all executions, status=passed/failed, finishedAt
  A->>A: dispatchRunNotification → Slack + dispatchRunFinalized → GitHub (check conclusion + sticky PR comment), both soft-fail, gated by branch allow-list (§11-12)
```

**At the instance limit.** The limit check lives in `createExecutions` only
(`routes/runs/create-executions.ts`). Once the API answers 402, the reporter prints one notice (with the
reset date from `details.resetsAt`) and stops sending results for the rest of the run; only the finalize
call still goes out, so the run is not left open. The CI job itself is never affected. §10 has the full
sequence.

---

## 9. Sequence: trace viewing

Traces are **never** prefetched. Clicking a trace mints a 15-minute presigned object-store URL on demand,
then opens the official Playwright viewer, which fetches the zip cross-origin (the bucket's CORS policy
has to allow the viewer; the API adds that rule at boot in production, best-effort, §2).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (ArtifactsRow)
  participant A as API
  participant S as Object store
  participant V as trace.playwright.dev

  B->>B: window.open('', '_blank')  (popup-blocker-safe)
  B->>A: GET /v1/runs/:runId/attachments/:id/url  (requireReadAccess, membership-scoped)
  A->>S: presignGet(objectKey, 900s)
  A-->>B: { url }  (expires in 15 min)
  B->>V: open ?trace=<presigned url>
  V->>S: GET trace.zip  (CORS: allow trace.playwright.dev)
  S-->>V: 200 trace bytes
  Note over B,V: screenshots/videos differ, presigned inline at page load and rendered via img/video
```

---

## 10. Limits & usage

Nothing in Nijam is paid and no org is entitled to more than another. The only limits are three
optional env variables on the API (`src/lib/limits.ts`, parsed strictly by `src/lib/env.ts`). They apply
to every org and account on the instance alike, **unset means unlimited / open**, and a malformed value
(not a positive integer, or not `true`/`false` for the switch) stops the boot with a message that names
the variable, so a typo can never quietly turn a limited instance into an unlimited one.

| Variable | Unset | Checked in | When reached |
|---|---|---|---|
| `MAX_TESTS_PER_MONTH` | no limit | `createExecutions` (`routes/runs/create-executions.ts`) | 402 `USAGE_LIMIT_REACHED` with `details { limit, tests, resetsAt }` |
| `MAX_ORGS_PER_USER` | no limit | `createOrg` (`services/org.ts`) | 403 `ORG_LIMIT_REACHED` with `details { limit }` |
| `SIGNUP_DISABLED` | sign-up open | `signup` and the Google/GitHub callback (§7) | 403 `SIGNUP_DISABLED` (the social callback returns to `/login?oauthError=signup_disabled`) |

**Counting.** `services/usage.ts` keeps one `org_usage_periods` row per org per monthly cycle, created on
first use. The cycle is anchored on the org's creation day at midnight UTC (an org created on the 15th
resets on the 15th, and short months clamp to their last day). One test is one stored `test_executions`
row: retries and shards count, every framework counts the same, and only **newly stored** rows are added,
so a retried batch is never counted twice. Usage is counted whether or not a limit is set.

**Enforcement.** `createExecutions` checks the limit only when `MAX_TESTS_PER_MONTH` is set, and only
before storing. An org **already at or over** the limit gets the 402 and nothing from that batch is
stored; the batch that *crosses* the limit is stored in full, so a run is never cut mid-batch.

```mermaid
sequenceDiagram
  autonumber
  participant R as Reporter (CI)
  participant A as API
  participant DB as Postgres

  Note over A: MAX_TESTS_PER_MONTH=1000, the org is at 996 test results this cycle
  R->>A: POST /v1/runs/:id/executions  (batch of 16, Bearer ingest key)
  A->>DB: get-or-create this cycle's org_usage_periods row → 996, under the limit
  A->>DB: insert executions (ON CONFLICT DO NOTHING) → 16 stored
  A->>DB: test_results = 996 + 16 = 1012
  A-->>R: 200 { ok: true }  (the crossing batch is stored in full)
  R->>A: POST /v1/runs/:id/executions  (next batch)
  A->>DB: read the cycle row → 1012, at or over the limit
  A-->>R: 402 USAGE_LIMIT_REACHED, details { limit: 1000, tests: 1012, resetsAt }
  R->>R: print the notice once (limit, count, reset date) and stop sending
  Note over R: no more executions, artifacts or source for this run
  R->>A: PATCH /v1/runs/:id  (finalize is still sent, so the run is not left open)
  A->>DB: finalize from the executions that were stored
  Note over R,A: the CI job and its exit code are never affected
  Note over A,DB: at resetsAt a new cycle row starts at 0 and reporting resumes
```

**Usage endpoint.** `GET /v1/orgs/:orgId/usage` (`getOrgUsage`, `routes/orgs/get-usage.ts`, any org
member) returns `{ tests, limit, over, periodStart, resetsAt, members, pendingInvites }`: this cycle's
count, the instance limit (`null` when there is none), whether the next batch would be refused, the cycle
bounds, and the member and live pending-invitation counts (neither of which is limited). It backs the
dashboard's `/orgs/:id/usage` page.

**Instance endpoint.** `GET /v1/instance` (`getInstance`, `routes/instance/get-instance.ts`) is
**public**, because the sign-in and sign-up pages need it before anyone is authenticated, and it carries
no secrets and no org ids. The shape is
`{ limits: { testsPerMonth, orgsPerUser }, sso: { enabled, enforced, providerName }, signupOpen }`.
A limit is `null` when unlimited, and `signupOpen` is false only when `SIGNUP_DISABLED=true` and at least
one account exists.

**Org limit.** `createOrg` counts the orgs the caller has **created** (`orgs.created_by_user_id`) and
answers 403 `ORG_LIMIT_REACHED` at `MAX_ORGS_PER_USER`. `listOrgs` returns `canCreate` next to the list
(false once the account has created as many orgs as the instance allows), so the dashboard knows before
it asks. Joining an org, by invitation or by single sign-on auto-join, is never limited.

**Hosted sandbox.** nijam.dev is the same code with `MAX_TESTS_PER_MONTH` and `MAX_ORGS_PER_USER` set
(1,000 and 1 at the time of writing; the docs page "Hosted sandbox limits" is the reference). A
self-hosted instance sets nothing and has no limits.

---

## 11. Sequence: Slack connect & dispatch

Connecting is an **org-admin OAuth round-trip**; the bot token is **AES-256-GCM encrypted** at rest and
never returned to a client. Dispatch is wired into run **finalize** and is **soft-fail by contract**, it
never affects ingestion. A post/auth failure flips the integration to `error` (for the UI) and reports to
Sentry; the reporter only ever sees its own `ok`.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (admin)
  participant A as API
  participant DB as Postgres
  participant SL as Slack

  Note over B,SL: Connect, OAuth, admin-only
  B->>A: POST /v1/orgs/:orgId/integrations/slack/install
  A->>A: assertOrgAdmin → HMAC-sign state(orgId)
  A-->>B: { url }, Slack authorize URL
  B->>SL: authorize the Nijam app
  SL->>A: GET /v1/integrations/slack/callback?code&state (public route)
  A->>A: verify HMAC state → re-assert org admin
  A->>SL: oauth.v2.access, exchange code for bot token
  A->>DB: AES-256-GCM encrypt → upsert slack_integrations
  A-->>B: redirect → Slack settings (pick default channel)

  Note over A,SL: Dispatch, on run finalize, soft-fail
  A->>DB: load slack_integrations + project_slack_settings
  A->>A: enabled? branch in allow-list (empty=all)? trigger matches?
  A->>DB: decrypt bot token (in-process only)
  A->>SL: chat.postMessage(channel, Block Kit / Classic)
  A-->>A: on failure → status=error + lastError + Sentry (reporter unaffected)
```

**Routing & gating.** The post target is the **project override channel** (`project_slack_settings.channelId`)
or the **org default**; a project with `enabled=false` is muted. Trigger modes (`every` / `fail` /
`failflaky` / `regression`) and the **branch allow-list** are both checked before sending, an empty list
means every branch, and a run with no detected branch is skipped whenever a filter is set. Message
**layout** (Block Kit / Classic) and **detail level** (compact / full) are org-level. All Slack config is
**lazy** (`getSlackConfig()`); with the env unset the feature is inert (`503 SLACK_NOT_CONFIGURED`).

---

## 12. Sequence: GitHub connect & dispatch

Connecting is an **org-admin GitHub App install**. Unlike Slack there's **no secret at rest**, the App
mints short-lived, installation-scoped tokens on demand (octokit signs the app JWT, exchanges it for an
installation token, and caches it). Dispatch happens twice, an **in-progress check** when a run starts on
a PR (from ingest) and the **check conclusion + a sticky PR comment** on finalize (beside the Slack
dispatch in `run-completion`), and is **soft-fail by contract**: a failure flips the installation to
`error` (for the UI) and reports to Sentry, never affecting ingestion.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (admin)
  participant A as API
  participant DB as Postgres
  participant GH as GitHub

  Note over B,GH: Connect, GitHub App install, admin-only
  B->>A: POST /v1/orgs/:orgId/integrations/github/install
  A->>A: assertOrgAdmin → HMAC-sign state(orgId) (key derived from app private key)
  A-->>B: { url }, GitHub App install URL (app slug + state)
  B->>GH: install the Nijam App, choose repositories
  GH->>A: GET /v1/integrations/github/setup?installation_id&state (public route)
  A->>A: verify HMAC state → re-assert org admin
  A->>DB: upsert github_installations (installation id + account, NO token)
  A-->>B: redirect → GitHub settings (toggle checks / comments)

  Note over A,GH: Dispatch, soft-fail, tokens minted on demand
  Note over A,GH: on run start (PR) → dispatchRunStarted (from createRun)
  A->>GH: app JWT → installation token (on demand, cached) → checks.create(head_sha, in_progress)
  A->>DB: store runs.github_check_run_id
  Note over A,GH: on run finalize → dispatchRunFinalized (beside Slack)
  A->>A: gate, connected? project enabled? branch in allow-list (empty = all)?
  A->>GH: checks.update(conclusion = success for pass/flaky, failure for fail)
  A->>GH: issues comment, upsert sticky comment for this PR → store runs.github_comment_id
  A-->>A: on any failure → status=error + lastError + Sentry (ingestion unaffected)
```

**Routing & gating.** A run is posted only when GitHub is configured, the org has an **installation**, the
run carries a `repository`, the project isn't muted, and the run's branch is in the project's allow-list
(empty = every branch; a run with no branch is skipped whenever a filter is set), the same gate as Slack.
Two **org-level toggles** act independently: **post checks** and **post comments**. The **status check** is
posted on the **PR head SHA** (the reporter sends the real head commit, not GitHub's synthetic merge SHA),
so it lands beside the other required checks; an already-open check is **always** concluded on finalize
(even if "post checks" was turned off mid-run) so it never sticks on "in progress". The **comment** needs a
`prNumber` and is **sticky per (project, PR)**, the prior run's comment id is reused and edited in place,
so a PR carries one rolling result comment instead of a pile. The check-run id and comment id live on
`runs`. All GitHub config is **lazy** (`getGitHubConfig()`); with the env unset the feature is inert
(`503 GITHUB_NOT_CONFIGURED`).

---

### Shard clubbing (matrix runs)
All matrix shards of one CI workflow **club into a single run**: `createRun` get-or-creates on
`(project, group_key=ciRunId#attempt)`, executions are stamped with `shard_index` (the reporter's
**1-based shard id**, `i` of `N`), run stats are derived from the merged executions, and the run finalizes
only once every shard reports. Each attempt shows a `shard i/N` chip; the run shows an `N shards` badge.
(Earlier the `finalizeRun` ingest call was unauthenticated, that gap is now closed with `requireIngestKey`.)

**Where the shard id comes from** (reporter side): the Playwright and Vitest reporters send
`shardIndex`/`shardTotal` on `createRun` straight from the runner's **native** shard, `config.shard.current`
/ `.total` for Playwright and `config.shard.index` / `.count` for Vitest (both 1-based). For a **manual
fan-out**, specs split across CI jobs _without_ `--shard` (so no native shard), the **Playwright** reporter
falls back to the `NIJAM_SHARD_INDEX` / `NIJAM_SHARD_TOTAL` env vars (1-based index, total job count) to
supply the same values; native shard wins when both are present. The **Vitest** reporter has no such
override (native `--shard` only), and the **pytest** reporter sends no shard id at all, its manual fan-out
relies on `autoComplete=false` + a post-matrix complete instead of shard clubbing.

### Re-run clubbing (retry only the failures)
A re-run is a **new run with the same `ciRunId` and a higher `ci_run_attempt`** (so a distinct
`group_key`, never merged in storage). Two layers sit on top:
- **Fetch what failed**: before a retry, CI calls `getFailedTests` (ingest-key authed) for the prior
  attempt and gets each failed test's stable id + `file:line`; a reporter CLI (`nijam-pw fetch-failed`,
  pytest/vitest equivalents) turns that into a framework-native filter so the retry runs **only those**.
  The retry's run is flagged `partial_rerun` and clubs under the original `ciRunId` (on GitHub the same
  `GITHUB_RUN_ID` does this automatically; other CIs pin it via `NIJAM_RUN_GROUP`/`NIJAM_RUN_ATTEMPT`).
- **Club on the UI** (read-side only): `listProjectRuns` paginates over **groups** (`coalesce(ci_run_id,
  id)`), and `getRun` attaches a `group` block with every attempt + a **rolled-up** status
  (`services/run-group.ts`): a test's outcome is its status in the latest attempt that ran it, a test
  that failed then later passed is `recovered`, so a green retry flips the group to passed/flaky. Storage
  is untouched; clubbing is computed at read time.
