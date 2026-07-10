# Nijam, Architecture & UI⇄API Integration

> "Sentry for Playwright." Test-analytics platform across three codebases:
> **`api`** (Hono + Drizzle + Neon, on Railway · `api.nijam.dev`),
> **`web-app`** (React 19 SPA + Vite + TanStack, on Vercel · `www.nijam.dev`),
> **`pw-reporter`** (`@nijam/pw-reporter`, the CI uploader on npm).
>
> Snapshot as of 2026-06-07. The dashboard covers run history & detail, a per-spec **file view** with
> traces/screenshots/videos, a **test explorer** (every distinct test's latest status), per-test
> **detail** with inline source + run history, **flaky-test** tracking (with a per-project **flakiness
> trend**), **two org roles** (admin/member), **email/password + Google/GitHub social login** (in-house
> auth, merge by verified email), destructive **deletes** (run / project / org, each with R2 cleanup),
> two CI-facing **integrations**, **Slack notifications** (per-org workspace OAuth) and a **GitHub App**
> (PR status checks + sticky PR comments), both with per-project mute/branch routing, and **plans &
> billing** (Free / Pro **$20/mo + $0.001/test early-bird metered overage** via **Polar**, a Merchant of
> Record). A separate **Starlight docs site** (`docs.nijam.dev`) documents the reporter, concepts,
> integrations, and billing. Diagrams are Mermaid; render in VS Code (Markdown Preview Mermaid
> extension) or on GitHub.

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
10. [Sequence: billing & upgrade (Polar)](#10-sequence-billing--upgrade-polar)
11. [Sequence: Slack connect & dispatch](#11-sequence-slack-connect--dispatch)
12. [Sequence: GitHub connect & dispatch](#12-sequence-github-connect--dispatch)

---

## 1. System context & deployment

Three clients (browser SPA, CI reporter, external trace viewer), two app tiers (Vercel static / Railway
Node), three managed backends (Neon / R2 / Resend). Note the browser and the trace viewer fetch **R2
directly** via short-lived presigned URLs, bytes never proxy through the API on read.

```mermaid
flowchart LR
  subgraph clients["Clients"]
    browser["Browser, React SPA user"]
    ci["CI runner + @nijam/pw-reporter"]
    viewer["trace.playwright.dev (external viewer)"]
  end

  subgraph vercel["Vercel · www.nijam.dev"]
    web["Static SPA (Vite build, SPA rewrite)"]
  end

  subgraph railway["Railway · api.nijam.dev"]
    api["Hono API, Node 22, OpenAPIHono"]
  end

  subgraph managed["Managed data & services"]
    neon[("Neon Postgres, Drizzle (ws Pool)")]
    r2[("Cloudflare R2, artifacts / avatars / logos")]
    resend["Resend, transactional email"]
    polar["Polar, Merchant of Record (Pro billing)"]
    slack["Slack, workspace OAuth + chat.postMessage"]
    github["GitHub App, checks + PR comments (octokit; JWT → installation token)"]
  end

  subgraph ops["Build & deploy"]
    gh["GitHub repos: api, web-app"]
    gha["GitHub Actions, db-migrate"]
  end

  browser -->|HTTPS static| web
  web -->|"fetch · credentials:include · baseUrl=VITE_API_URL"| api
  ci -->|"ingest · Authorization: Bearer secret key"| api
  browser -->|"presigned GET img/video"| r2
  viewer -->|"presigned GET trace.zip (R2 CORS)"| r2
  api --> neon
  api --> r2
  api --> resend
  api -->|"checkout / portal sessions"| polar
  polar -->|"webhook subscription.* (Standard Webhooks, signed)"| api
  browser -->|"hosted checkout / customer portal"| polar
  browser -->|"install (OAuth authorize)"| slack
  slack -->|"redirect → /integrations/slack/callback"| api
  api -->|"chat.postMessage (bot token, AES-GCM at rest)"| slack
  browser -->|"install (GitHub App)"| github
  github -->|"redirect → /integrations/github/setup"| api
  api -->|"checks.create / issues.createComment (installation token, minted on demand)"| github
  gh -->|push main| gha
  gha -->|drizzle-kit migrate| neon
  gh -->|auto-deploy| vercel
  gh -->|auto-deploy| railway

  classDef store fill:#eef2ff,stroke:#6366f1,color:#312e81;
  class neon,r2 store;
```

**Cross-cutting facts.** Same registrable domain (`nijam.dev`) → session cookie is `SameSite=Lax`
(still cross-**origin**, so CORS allows exactly `WEB_URL`). **Vercel PR previews** are the exception:
when `PREVIEW_ORIGIN_REGEX` matches the request `Origin`, CORS echoes that origin too **and** the cookie
is issued `SameSite=None; Secure` for that response, a preview is cross-**site** (a different
registrable domain), so `Lax` wouldn't ride along; prod stays `Lax` (`lib/origins.ts` + `lib/cookies.ts`
agree on what counts as a preview origin). R2 bucket is **private**; the only public read path is a
presigned URL. `VITE_API_URL` is inlined at SPA **build** time. A separate **Starlight docs site** (its
own repo) builds to static HTML and deploys to `docs.nijam.dev` as an independent Vercel project.

---

## 2. Request lifecycle & middleware

Every API request flows through CORS → (optional rate limit) → zod validation → an auth gate → handler →
services → stores. Errors always render the envelope `{ error: { code, message, field? } }`.

```mermaid
flowchart TD
  req["HTTPS request"] --> cors["CORS, origin=WEB_URL, credentials=true"]
  cors --> rl{"rate-limited path? (signup/login/resend/forgot)"}
  rl -->|yes| rlmw["hono-rate-limiter (in-memory)"] --> route
  rl -->|no| route["OpenAPIHono route match"]
  route --> zod{"zod request valid?"}
  zod -->|no| verr["defaultHook → 400 VALIDATION_FAILED"]
  zod -->|yes| gate{"auth gate"}

  gate -->|public| handler
  gate -->|"requireAuth"| sess["cookie nijam_session → sha256 → sessions row → c.user"]
  gate -->|"requireIngestKey"| key["Bearer token → sha256 → secret_keys row → c.secretKey"]
  sess -->|miss/expired| u401["401 UNAUTHORIZED / SESSION_EXPIRED"]
  key -->|miss| i401["401 INGEST_UNAUTHORIZED"]
  sess --> handler["route handler"]
  key --> handler

  cors -.->|"POST /v1/billing/webhook (raw body, no zod/auth)"| whk["validateEvent, Standard Webhooks signature"]
  whk -->|bad sig| w403["403 UNAUTHORIZED"]
  whk --> handler

  handler --> svc["services/*, org, secret-keys, run-detail, storage, email, verification, billing, polar"]
  svc --> db[("Neon (Drizzle)")]
  svc --> r2[("R2 (presign / put / get)")]
  svc --> mail["Resend"]
  handler --> ok["2xx JSON (zod-typed response)"]
  handler -.->|throw HttpError| oerr["app.onError → error envelope"]

  classDef err fill:#fee2e2,stroke:#dc2626,color:#7f1d1d;
  class verr,u401,i401,oerr,w403 err;
```

---

## 3. API surface map

Every endpoint, grouped by OpenAPI tag and **colour-coded by auth**:
🟢 public · 🔵 session cookie (`requireAuth`) · 🟠 ingest secret key (`requireIngestKey`) · 🟣 Polar webhook
(Standard Webhooks signature). Within the 🔵 set, managing people/billing/org-settings and every
destructive delete are **admin-only** (`assertOrgAdmin`), see the access model below. `operationId` is
what drives the generated frontend client.

```mermaid
flowchart TB
  subgraph auth["auth"]
    a_signup["POST /v1/auth/signup · signup"]
    a_login["POST /v1/auth/login · login"]
    a_verify["POST /v1/auth/verify-email · verifyEmail"]
    a_resend["POST /v1/auth/resend-verification · resendVerification"]
    a_forgot["POST /v1/auth/forgot-password · forgotPassword"]
    a_reset["POST /v1/auth/reset-password · resetPassword"]
    a_oauthstart["GET /v1/auth/oauth/:provider/start · (plain redirect)"]
    a_oauthcb["GET /v1/auth/oauth/:provider/callback · (plain redirect)"]
    a_me["GET /v1/auth/me · getMe"]
    a_updme["PATCH /v1/auth/me · updateMe"]
    a_logout["POST /v1/auth/logout · logout"]
    a_avup["POST /v1/auth/me/avatar · uploadMyAvatar"]
    a_avdel["DELETE /v1/auth/me/avatar · deleteMyAvatar"]
    s_avatar["GET /v1/users/:userId/avatar · (plain serve)"]
  end

  subgraph orgs["orgs & invitations"]
    o_list["GET /v1/orgs · listOrgs"]
    o_create["POST /v1/orgs · createOrg"]
    o_get["GET /v1/orgs/:orgId · getOrg"]
    o_update["PATCH /v1/orgs/:orgId · updateOrg ⚑admin"]
    o_delete["DELETE /v1/orgs/:orgId · deleteOrg ⚑admin"]
    o_logoup["POST /v1/orgs/:orgId/logo · uploadOrgLogo ⚑admin"]
    o_logodel["DELETE /v1/orgs/:orgId/logo · deleteOrgLogo ⚑admin"]
    s_logo["GET /v1/orgs/:orgId/logo · (plain serve)"]
    o_members["GET /v1/orgs/:orgId/members · listOrgMembers"]
    o_rmmember["DELETE /v1/orgs/:orgId/members/:userId · removeOrgMember ⚑admin"]
    o_rolechg["PATCH /v1/orgs/:orgId/members/:userId · updateOrgMemberRole ⚑admin"]
    o_invlist["GET /v1/orgs/:orgId/invitations · listOrgInvitations"]
    o_invcreate["POST /v1/orgs/:orgId/invitations · createOrgInvitation ⚑admin"]
    o_invrevoke["DELETE /v1/orgs/:orgId/invitations/:invitationId · revokeOrgInvitation ⚑admin"]
    i_preview["GET /v1/invitations/:token · previewInvitation"]
    i_accept["POST /v1/invitations/:token/accept · acceptInvitation"]
    o_billing["GET /v1/orgs/:orgId/billing · getOrgBilling"]
    o_checkout["POST /v1/orgs/:orgId/billing/checkout · createBillingCheckout ⚑admin"]
    o_portal["POST /v1/orgs/:orgId/billing/portal · createBillingPortal ⚑admin"]
  end

  subgraph projects["projects"]
    p_create["POST /v1/orgs/:orgId/projects · createProject"]
    p_list["GET /v1/orgs/:orgId/projects · listOrgProjects"]
    p_get["GET /v1/projects/:id · getProject"]
    p_update["PATCH /v1/projects/:id · updateProject"]
    p_delete["DELETE /v1/projects/:id · deleteProject ⚑admin"]
    p_tests["GET /v1/projects/:projectId/tests · listProjectTests"]
    p_test["GET /v1/projects/:projectId/tests/:testId · getProjectTest"]
    p_flaky["GET /v1/projects/:projectId/flaky-tests · listProjectFlakyTests"]
    p_flakytrend["GET /v1/projects/:projectId/flaky-trend · getProjectFlakyTrend"]
  end

  subgraph keys["secret-keys"]
    k_list["GET /v1/orgs/:orgId/secret-keys · listSecretKeys"]
    k_create["POST /v1/orgs/:orgId/secret-keys · createSecretKey"]
    k_delete["DELETE /v1/orgs/:orgId/secret-keys/:keyId · deleteSecretKey"]
  end

  subgraph runsR["runs, read (dashboard)"]
    r_list["GET /v1/projects/:projectId/runs · listProjectRuns"]
    r_filters["GET /v1/projects/:projectId/runs/filters · getProjectRunFilters"]
    r_get["GET /v1/runs/:id · getRun"]
    r_delete["DELETE /v1/runs/:id · deleteRun ⚑admin"]
    r_filetests["GET /v1/runs/:runId/tests · getRunFileTests"]
    r_source["GET /v1/runs/:runId/source · getRunSource"]
    r_arturl["GET /v1/attachments/:attachmentId/url · getArtifactUrl"]
  end

  subgraph runsI["runs, ingest (reporter)"]
    r_create["POST /v1/runs · createRun"]
    r_exec["POST /v1/runs/:id/executions · createExecutions"]
    r_artifact["POST /v1/runs/:id/executions/:eid/artifacts/:kind · uploadArtifact"]
    r_uploadsrc["POST /v1/runs/:id/source · uploadRunSource"]
    r_finalize["PATCH /v1/runs/:id · finalizeRun"]
    r_failed["GET /v1/projects/:projectId/failed-tests · getFailedTests (identifiers only)"]
  end

  subgraph billingT["billing (Polar)"]
    b_webhook["POST /v1/billing/webhook · Polar → API (signed, off-spec)"]
  end

  subgraph integ["integrations (Slack + GitHub)"]
    g_cb["GET /v1/integrations/slack/callback · slackOAuthCallback"]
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
  end

  classDef pub fill:#dcfce7,stroke:#16a34a,color:#14532d;
  classDef sess fill:#dbeafe,stroke:#2563eb,color:#1e3a8a;
  classDef ingest fill:#ffedd5,stroke:#ea580c,color:#7c2d12;
  classDef webhook fill:#f3e8ff,stroke:#9333ea,color:#581c87;

  class a_signup,a_login,a_verify,a_resend,a_forgot,a_reset,a_oauthstart,a_oauthcb,s_avatar,s_logo,i_preview,g_cb,gh_cb pub;
  class a_me,a_updme,a_logout,a_avup,a_avdel,o_list,o_create,o_get,o_update,o_delete,o_logoup,o_logodel,o_members,o_rmmember,o_rolechg,o_invlist,o_invcreate,o_invrevoke,i_accept,o_billing,o_checkout,o_portal,p_create,p_list,p_get,p_update,p_delete,p_tests,p_test,p_flaky,p_flakytrend,k_list,k_create,k_delete,r_list,r_filters,r_get,r_delete,r_filetests,r_source,r_arturl,g_get,g_install,g_update,g_disc,g_chan,g_test,g_pget,g_pput,gh_get,gh_install,gh_update,gh_disc,gh_repos,gh_pget,gh_pput sess;
  class r_create,r_exec,r_artifact,r_uploadsrc,r_finalize,r_failed ingest;
  class b_webhook webhook;
```

**Access model.** Reads are scoped by **org membership** (`assertOrgMember` / `getMembership` /
`findProjectForMember`); non-members get a 404 (anti-enumeration). **Two roles** sit on top: **members** do
the test-analytics work (view everything; create/edit projects & runs; manage secret keys), while
**admins** (`assertOrgAdmin` → 403 `FORBIDDEN`) manage people (invite / remove / change-role / revoke),
billing (checkout / portal + seeing amounts), org settings (update / logo), and every **destructive
delete** (run, project, org). An org always keeps ≥ 1 admin (`LAST_ADMIN`); the creator is seeded as
admin. `getOrg`/`listOrgs` return the caller's `role` so the UI mirrors the gating, and `getOrgBilling`
nulls `estimateCents` for members. Ingest is scoped by the secret key's org/project via `keyAllowsProject`;
a mismatch returns the resource's own 404. Ingest keys are otherwise **write-only**, with **one
deliberate exception**: `getFailedTests` (`GET /v1/projects/:projectId/failed-tests`) is ingest-key
authed and returns **only failed-test identifiers** (testId/file/line/title) for a `ciRunId`'s prior
run, so CI can re-run just the failures with the key it already holds (no traces or other data leak). **Slack** follows the same model: reads
(`getOrgSlackIntegration`, `getProjectSlackSettings`) are member-visible, every mutation is admin-only, and
the **OAuth callback is the one public route**, CSRF-guarded by an HMAC-signed `state` re-asserted as an
org admin. The bot token is **never** serialized to a client. **GitHub** mirrors this exactly (reads
member-visible, mutations admin-only, the **App setup callback** the lone public route, an HMAC `state`
re-asserted as admin), but stores **no secret at all**: it's a GitHub **App**, so per-installation tokens
are minted on demand from the app private key and never persisted.

---

## 4. Data model

Nineteen tables. **Social login** adds `oauth_accounts` (a user's linked Google/GitHub identities,
unique on `(provider, provider_user_id)`) and makes `users.password_hash` **nullable**, email is the
identity key, so an OAuth login links to the existing user with the same **verified** email (or creates
one). Orgs own everything; access is via the `org_members` join, which now carries a **role**
(`admin`/`member`), `org_invitations` carries the role to apply on accept. `orgs` also carries
**plan/billing** state (Polar, plan, status, customer/subscription ids, and the current Pro
**billing-cycle** window) and `created_by_user_id` (the per-user org-creation cap), and `org_usage_periods`
meters test-result usage per cycle (anniversary on Free, the Polar period on Pro). **Slack** adds two
1:1 tables: `slack_integrations` (one workspace per org; the bot token is **AES-256-GCM encrypted** at
rest, never the raw value) and `project_slack_settings` (per-project channel override, mute, and the
**branch allow-list**, empty = every branch). **GitHub** adds two more 1:1 tables: `github_installations`
(one **GitHub App** installation per org, installation id + the account it's on + the `postChecks`/
`postComments` toggles; **no token is stored**, short-lived installation tokens are minted on demand from
the app private key) and `project_github_settings` (per-project mute + branch allow-list, exactly like
Slack's). `runs` already carried the **PR coordinates** (`pr_number`, `repository`, set by the reporter
from CI); GitHub posting adds `github_check_run_id` and `github_comment_id` so the same check run and
**sticky PR comment** are updated, never duplicated. Token columns store **sha256 hashes**, never raw
values. Deletes cascade down the ownership tree; R2 objects (artifacts, org logos) are purged
**explicitly** on delete (batched, abort-on-failure).

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ email_verification_tokens : has
  users ||--o{ password_reset_tokens : has
  users ||--o{ oauth_accounts : "linked logins"
  users ||--o{ org_members : "is"
  users ||--o{ orgs : "created_by (nullable)"
  orgs  ||--o{ org_members : "has"
  orgs  ||--o{ org_invitations : has
  orgs  ||--o{ org_usage_periods : meters
  users ||--o{ org_invitations : "invited_by (nullable)"
  orgs  ||--o{ projects : owns
  orgs  ||--o{ secret_keys : owns
  projects ||--o{ secret_keys : "scopes (nullable)"
  users ||--o{ secret_keys : "created_by (nullable)"
  projects ||--o{ runs : has
  runs ||--o{ test_executions : has
  runs ||--o{ spec_sources : "has (uploaded source)"
  test_executions ||--o{ test_attachments : has
  orgs ||--o| slack_integrations : "connects (1:1)"
  projects ||--o| project_slack_settings : "routes (1:1)"
  orgs ||--o| github_installations : "installs (1:1)"
  projects ||--o| project_github_settings : "routes (1:1)"

  users {
    uuid id PK
    text email UK
    text passwordHash "nullable (OAuth-only users)"
    timestamp emailVerifiedAt
    text avatarObjectKey
  }
  oauth_accounts {
    uuid id PK
    uuid userId FK
    text provider "google|github"
    text providerUserId "UK with provider"
    text email "verified at link time"
  }
  sessions {
    uuid id PK
    uuid userId FK
    text tokenHash UK
    timestamp expiresAt
  }
  orgs {
    uuid id PK
    text name
    text logoObjectKey
    text plan "free|pro"
    text billingStatus "Polar sub status"
    text polarCustomerId
    text polarSubscriptionId
    timestamp billingCycleStart "Pro: Polar period"
    timestamp billingCycleEnd
    uuid createdByUserId FK "nullable (org-cap)"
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
  }
  projects {
    uuid id PK
    uuid orgId FK
    text name
    text icon
    text color
  }
  secret_keys {
    uuid id PK
    uuid orgId FK
    uuid projectId FK "nullable"
    text scope "org|project"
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
    text groupKey "ciRunId#attempt (shard club)"
    int shardTotal
    int ciRunAttempt "re-run attempt (UI clubbing by ciRunId)"
    boolean partialRerun "ran only the prior attempt's failed tests"
    int statTotal
    int statPassed "incl. flaky"
    int statFailed
    int statSkipped
    int statFlaky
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
    text content "inline (not R2)"
    int sizeBytes
  }
  org_usage_periods {
    uuid id PK
    uuid orgId FK
    timestamp periodStart "anniversary cycle"
    timestamp periodEnd
    int testResults "counted usage"
    boolean syncedToPolar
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
```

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
    sdk["@hey-api/client-fetch, baseUrl=VITE_API_URL, credentials:include"]
    cookie["Cookie: nijam_session (HttpOnly, SameSite=Lax)"]
    err["error envelope → isApiError → form.setError / notify"]
    page --> rq --> sdk
    sdk -. attaches .-> cookie
    sdk -->|"HTTPS → api.nijam.dev"| apinode["API"]
    apinode -->|2xx typed| rq
    apinode -->|"4xx {error}"| err
  end

  gen -. "imported by" .-> rq

  subgraph gates["Route gating"]
    beforeLoad["_authed/route.tsx beforeLoad → getMe (401 ⇒ redirect /login)"]
  end
  beforeLoad --> page
```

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
    login["/login"] --> login_op["login"]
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
    usettings["UserSettingsDialog"] --> updateMe
    usettings --> avop["uploadMyAvatar / deleteMyAvatar"]
  end

  subgraph home["Org (home) context"]
    r_projects["/orgs/:id/projects"] --> listOrgProjects
    r_projects --> createProject
    r_orgset["/orgs/:id/settings"] --> orgops["getOrg / updateOrg / upload+deleteOrgLogo / deleteOrg"]
    r_users["/orgs/:id/users"] --> userops["listOrgMembers / removeOrgMember / updateOrgMemberRole / list+create+revoke Invitation"]
    r_keys["/orgs/:id/keys"] --> keyops["listSecretKeys / createSecretKey / deleteSecretKey"]
    r_keys --> listOrgProjects
    r_billing["/orgs/:id/billing"] --> billops["getOrgBilling / createBillingCheckout / createBillingPortal"]
    r_integ["/orgs/:id/integrations + /…/integrations/{slack,github}"] --> integops["get/install/update/disconnect Org{Slack,Github} · listOrgSlackChannels / listOrgGithubRepos / testOrgSlack"]
  end

  subgraph proj["Project context"]
    r_runs["/…/runs"] --> runlist["listProjectRuns / getProjectRunFilters / deleteRun (⋮ menu, admin)"]
    r_run["/…/runs/:runId"] --> getRun
    r_file["/…/runs/:runId/file"] --> fileops["getRun / getRunFileTests / getArtifactUrl"]
    r_explorer["/…/explorer"] --> listProjectTests
    r_testdetail["/…/explorer/:testId"] --> tdops["getProjectTest / getRunSource / listProjectTests"]
    r_flaky["/…/flaky"] --> flakyops["listProjectFlakyTests / getProjectFlakyTrend"]
    r_pset["/…/settings"] --> pset["getProject / updateProject / deleteProject / get+updateProject{Slack,Github}Settings"]
  end
```

**Role gating (UI).** `useOrgRole(orgId)` (reads `getOrg`'s `role`) hides admin-only controls from members -
the Users invite/remove/role-change actions, Billing upgrade/portal + amounts, the org-settings form,
integration connect/disconnect & settings (Slack & GitHub, org- and project-level), and the Danger-zone
deletes (org / project / run). The API enforces the same with `assertOrgAdmin` (defence in depth).

---

## 7. Sequence: auth & session

Email-verified signup → argon2id login → cookie-bearing requests. Tokens are emailed raw, stored hashed.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser SPA
  participant A as API (api.nijam.dev)
  participant DB as Neon
  participant M as Resend

  B->>A: POST /v1/auth/signup {email,password}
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
  participant DB as Neon
  participant S as R2

  R->>A: onBegin · POST /v1/runs (Bearer key, shardIndex/shardTotal, ciRunId#attempt, branch/commitSha/prNumber/repository, CI-detected)
  A->>A: requireIngestKey → keyAllowsProject(project)
  A->>DB: INSERT … ON CONFLICT(project,group_key) DO NOTHING → get-or-create one run
  Note over R,A: every matrix shard converges on the SAME runId (clubbing)
  A-->>R: 201 { runId }
  Note over A: fresh insert on a PR → dispatchRunStarted → GitHub in-progress check (fire-and-forget, soft-fail, §12)

  Note over R: onTestEnd → buffer execution + queue artifact tasks (no network yet)

  R->>A: onEnd · POST /runs/:id/executions (drain buffer, shardIndex)
  A->>DB: upsert executions (idempotent on client id; stamped shard_index)
  Note over A: Pro org → API also pushes this batch's usage to Polar's meter (events.ingest, soft-fail, idempotent)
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
  A->>A: dispatchRunNotification → Slack + dispatchRunFinalized → GitHub (check conclusion + sticky PR comment); both soft-fail, gated by branch allow-list (§11-12)
```

---

## 9. Sequence: trace viewing

Traces are **never** prefetched. Clicking a trace mints a 15-minute presigned R2 URL on demand, then opens
the official Playwright viewer, which fetches the zip cross-origin (R2 CORS whitelists the viewer).

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (ArtifactsRow)
  participant A as API
  participant S as R2
  participant V as trace.playwright.dev

  B->>B: window.open('', '_blank')  (popup-blocker-safe)
  B->>A: GET /v1/attachments/:id/url  (requireAuth, membership-scoped)
  A->>S: presignGet(objectKey, 900s)
  A-->>B: { url }  (expires in 15 min)
  B->>V: open ?trace=<presigned R2 url>
  V->>S: GET trace.zip  (CORS: allow trace.playwright.dev)
  S-->>V: 200 trace bytes
  Note over B,V: screenshots/videos differ, presigned inline at page load and rendered via img/video
```

---

## 10. Sequence: billing & upgrade (Polar)

Upgrade is a hosted-checkout round-trip with the truth synced **back** by webhook. The Polar customer is
keyed by our `orgId` (`externalCustomerId`), so no pre-provisioning and webhooks come back tagged. The
billing page polls until the webhook flips the org to Pro.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (Billing page)
  participant A as API
  participant P as Polar (Merchant of Record)
  participant DB as Neon

  B->>A: POST /v1/orgs/:id/billing/checkout  (requireAuth, admin)
  A->>P: checkouts.create(externalCustomerId=orgId, product=Pro, successUrl)
  P-->>A: { url }
  A-->>B: { url }
  B->>P: redirect → hosted checkout (pay with card)
  P-->>B: redirect → /orgs/:id/billing?upgraded=1
  par webhook (server-to-server)
    P->>A: POST /v1/billing/webhook  subscription.active (signed)
    A->>A: validateEvent(rawBody, headers, POLAR_WEBHOOK_SECRET)
    A->>DB: orgs.plan='pro', billingStatus, polarCustomer/SubscriptionId, billing_cycle_start/end
  and client poll
    B->>A: GET /v1/orgs/:id/billing  (every 2s while ?upgraded=1)
    A-->>B: { plan, usage, limits, estimateCents (admin-only), resetsAt, over, enforced }
  end
  Note over B,A: plan='pro' ⇒ stop polling, toast "Welcome to Pro"
  Note over B,P: Manage billing → createBillingPortal → customerSessions.create → portal URL
  Note over P,A: cancel → subscription.canceled (stay Pro to period end) → subscription.revoked ⇒ plan='free', cycle cols nulled
```

**Plans & enforcement.** Free = 1,000 test-results/mo · 2 seats · 7-day retention; Pro = **$20/mo, 10,000
included, then $0.001/test linear overage** (early-bird, half the standard $0.002; the $20 base is
unchanged) · ∞ seats · 90-day. `org_usage_periods` counts ingested
executions per cycle, **anniversary** on Free, the **Polar subscription period** on Pro (mirrored into
`orgs.billing_cycle_start/end` by the webhook). `checkTestCap`/`seatUsage` gate **Free** ingest (402) and
invites (402) **only when `BILLING_ENFORCED=true`** (off = count, never block); **Pro never blocks**. Metered
overage is **live**: for Pro orgs the API pushes each stored batch to Polar's meter (`events.ingest`,
soft-fail, idempotent), and the billing page shows a linear estimate (`proChargeCents = $20 + $0.001 ×
overage`), billed in arrears by Polar. Billing **amounts and actions are admin-only**, `getOrgBilling` nulls
`estimateCents` for members, and checkout/portal require `assertOrgAdmin`. The **per-user org-creation cap**
(max 2, `created_by_user_id`) is **always** enforced. The billing **UI stays visible** regardless of the
flag, that's how users upgrade before blocking turns on.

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
  participant DB as Neon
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
  participant DB as Neon
  participant GH as GitHub

  Note over B,GH: Connect, GitHub App install, admin-only
  B->>A: POST /v1/orgs/:orgId/integrations/github/install
  A->>A: assertOrgAdmin → HMAC-sign state(orgId) (key derived from app private key)
  A-->>B: { url }, GitHub App install URL (app slug + state)
  B->>GH: install the Nijam App, choose repositories
  GH->>A: GET /v1/integrations/github/setup?installation_id&state (public route)
  A->>A: verify HMAC state → re-assert org admin
  A->>DB: upsert github_installations (installation id + account; NO token)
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
