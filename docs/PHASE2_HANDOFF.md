# Shadowbook — Phase 2 Implementation Handoff (Live Outlook, Microsoft Teams & Autonomous Scheduling)

This document hands off **Phase 2** of Shadowbook to the next Lead Orchestrator. Phase 1 is fully merged on `main`, deployed live on GCP Cloud Run, seeded on Neon Postgres `production`, and verified end-to-end.

---

## 1. Phase 1 Baseline (Already Built & Live)

- **Repository:** `https://github.com/johnsteer1/shadowbook` (local: `/Users/johnsteer/Repos/shadowbook`)
- **Live Cloud Run Services (`shadowbook-app`, `us-east1`):**
  - Web: `https://shadowbook-web-363155619133.us-east1.run.app`
  - API: `https://shadowbook-api-363155619133.us-east1.run.app`
  - Runtime SA: `shadowbook-runtime@shadowbook-app.iam.gserviceaccount.com`
  - Deploy SA (GitHub OIDC WIF): `github-deployer@shadowbook-app.iam.gserviceaccount.com`
- **Database:** Neon Postgres project `solitary-grass-47335629` (11 tables via Alembic `0001_initial_11_tables`, including `subscriptions`, `events`, `feedback`, `agent_runs`, `api_usage_ledger`).
- **Existing GCP Secrets (already wired to `shadowbook-api`):**
  - `DATABASE_URL`, `OPENROUTER_API_KEY`, `PARALLEL_API_KEY`, `LOGFIRE_TOKEN`, `APP_ACCESS_CODE`, `WEBHOOK_SECRET`
- **Phase 1 Channel & Job Scaffolding Already Merged (Currently in Safe Dry-Run Mode):**
  - `apps/api/src/shadowbook/channels/signing.py` — HMAC-SHA256 signed feedback tokens (`sign_feedback_token`, `verify_feedback_token`, per-recipient `rcpt` claim, 14-day expiry, `build_feedback_url`).
  - `apps/api/src/shadowbook/channels/graph_mail.py` — `GraphMailAdapter` (OAuth2 client credentials + `/v1.0/users/{mailbox}/sendMail`, per-recipient digest rendering, safe dry-run when Azure env vars are unset) + `check_inbound_mail_attachments` (recursive depth-bounded scanner rejecting attachments, nested Graph `value[]`, base64 data URIs, and `Content-Disposition: attachment`).
  - `apps/api/src/shadowbook/channels/teams.py` — `TeamsAdapter` + Adaptive Card v1.4 builder (`build_alert_card`, `wrap_teams_webhook_payload`), strict HTTPS allowlist (`.webhook.office.com`, `.office365.com`, `.logic.azure.com`, `.api.powerplatform.com`), `follow_redirects=False`, target URL redaction, safe dry-run when `TEAMS_WEBHOOK_URL` is unset.
  - `apps/api/src/shadowbook/api/routes/channels.py` — `POST /api/webhooks/graph-mail`, `POST /api/webhooks/teams`, Safe-Links-safe read-only `GET /api/feedback?token=...`, `POST /api/feedback/confirm`, and authenticated/token-backed `POST /api/feedback`.
  - `apps/api/src/shadowbook/api/routes/jobs.py` — `POST /api/jobs/daily-digest` and `POST /api/jobs/radar-refresh` (authenticated via `X-Webhook-Secret` or unlocked `shadowbook_access` cookie).
  - `apps/api/src/shadowbook/config.py` — Settings fields already defined: `azure_tenant_id`, `azure_client_id`, `azure_client_secret`, `graph_mailbox_address`, `teams_webhook_url`.

---

## 2. Human Prerequisites (Required Before Flipping Dry-Run → Live)

Before live delivery can be smoke-tested against real Outlook / Teams tenants, the operator must provision the following credentials and store them in **GCP Secret Manager** (`shadowbook-app`), granting `roles/secretmanager.secretAccessor` to `shadowbook-runtime@shadowbook-app.iam.gserviceaccount.com`:

| Secret Name | Purpose | Setup Notes |
| :--- | :--- | :--- |
| `AZURE_TENANT_ID` | Entra ID Directory (tenant) ID | From Azure Portal → Microsoft Entra ID |
| `AZURE_CLIENT_ID` | App Registration Application ID | Dedicated `Shadowbook-Mail-Agent` app |
| `AZURE_CLIENT_SECRET` | App Registration Client Secret | Rotate annually; never print or commit |
| `GRAPH_MAILBOX_ADDRESS` | Dedicated Shadowbook mailbox | e.g., `shadowbook@<domain>` — **must** be scoped via Exchange Online `New-ApplicationAccessPolicy` so the app can ONLY access this single mailbox (never tenant-wide mail!) |
| `TEAMS_WEBHOOK_URL` | Default Teams channel webhook | Created via Teams **Workflows** ("Post to a channel when a webhook request is received" → `*.logic.azure.com` / `*.api.powerplatform.com`) |

**Required Microsoft Graph Application Permissions (Admin-Consented, Mailbox-Scoped):**
- `Mail.Send` — outbound daily digests and critical breach alerts
- `Mail.Read` — reading attachment-free inbound message bodies for Graph change notifications (never call `/attachments`)

---

## 3. Phase 2 Engineering Scope

### Track A — Live Outlook / Microsoft Graph Bidirectional Integration
1. **Graph Change Notification Handshake & Renewal (`apps/api/src/shadowbook/channels/graph_subscriptions.py` + `routes/channels.py`):**
   - Support Microsoft Graph's mandatory webhook validation handshake on `POST /api/webhooks/graph-mail`: when query param `validationToken` is present, return `PlainTextResponse(validationToken, status_code=200)` (validate token length/format and never echo HTML).
   - Verify `clientState` on incoming Graph change notifications (`value[]`) using UTF-8-safe `hmac.compare_digest` against a derived/configured secret before processing.
   - When a Graph notification contains only a resource reference (`resourceData.id` / `users/{mailbox}/messages/{id}`), fetch **only** the minimal safe projection via Graph API:
     `GET /v1.0/users/{mailbox}/messages/{id}?$select=id,subject,from,receivedDateTime,hasAttachments,bodyPreview,body`
     - **HARD INVARIANT:** Never call `/attachments`. If `hasAttachments` is `true` OR `check_inbound_mail_attachments(...)` triggers on the message payload/body, reject immediately, do **not** persist any content, and optionally send a clean plain-text auto-reply stating that Shadowbook is 100% public-data only and rejects all attachments.
   - For attachment-free public emails (e.g., forwarded public press release URLs or municipal docket links), persist an `Event` (`source="graph_mail"`), extract public URLs, and optionally trigger `triage_monitor_event` when matched to an existing Twin.
   - Add `POST /api/jobs/graph-subscription-renew` (protected by `require_job_auth`) to create or renew the Graph Inbox subscription (`POST /v1.0/subscriptions` / `PATCH /v1.0/subscriptions/{id}`) before Microsoft Graph's 4,230-minute (~2.9 day) maximum expiry.
2. **Real-Time Breach Alert Dispatch:**
   - Hook into `apps/api/src/shadowbook/agents/triage.py` (or post-commit dispatcher in `webhooks_parallel.py` / `twins.py`) so whenever a triaged event flips a hypothesis to `breached` or reaches `severity` meeting an active `Subscription.min_severity`, Shadowbook dispatches immediate alerts via `GraphMailAdapter` and `TeamsAdapter` (with per-target failure isolation so alert failures never roll back triage persistence).

### Track B — Live Microsoft Teams Interactive Integration
1. **Power Automate Workflows Webhook Compatibility (`apps/api/src/shadowbook/channels/teams.py`):**
   - Verify Adaptive Card v1.4 payload envelope (`type: "message"`, `attachments: [{contentType: "application/vnd.microsoft.card.adaptive", content: ...}]`) against Microsoft Teams **Workflows** (`*.logic.azure.com` / `*.api.powerplatform.com`), since legacy O365 Incoming Webhooks are deprecated.
   - Add a live connectivity / dry-run test helper (`POST /api/subscriptions/{id}/test` gated by `require_paid_access`) that sends a labeled test Adaptive Card or test email and returns a redacted `DeliveryResult`.
2. **Inbound Teams Callback & Mentions (`apps/api/src/shadowbook/api/routes/channels.py`):**
   - Support Power Automate outbound HTTP action callbacks into `POST /api/webhooks/teams` (signed with `X-Shadowbook-Signature` HMAC-SHA256) so analysts can post public URLs / market observations from a Teams channel directly into a Twin's event timeline and trigger triage.
   - Ensure Teams Adaptive Card one-click feedback links open the Safe-Links-safe confirmation flow (`GET /api/feedback?token=...` → `POST /api/feedback/confirm`) without ever leaking tokens to Logfire or browser history logs.

### Track C — Subscriptions Management UI & Cloud Scheduler / Deploy Ops
1. **Subscriptions API & UI (`apps/api/src/shadowbook/api/routes/subscriptions.py` + `apps/web/src/app/subscriptions/page.tsx`):**
   - `GET /api/subscriptions` (read-only list; **must redact** Teams webhook URLs to hostname/masked label — never expose raw secret webhook URLs in API responses).
   - `POST /api/subscriptions`, `PATCH /api/subscriptions/{id}`, `DELETE /api/subscriptions/{id}`, `POST /api/subscriptions/{id}/test` (all gated by `Depends(require_paid_access)`).
   - Validate `channel == "email"` targets as valid email addresses and `channel == "teams"` targets against `_is_valid_webhook_url` allowlist before persisting.
   - Add institutional Zinc **Alerts & Subscriptions** page (`/subscriptions`) + top-nav link in `AppShell` allowing operators to configure per-Twin or global Outlook/Teams alert routing and trigger test deliveries.
2. **Cloud Run Secret Wiring & Cloud Scheduler (`.github/workflows/deploy.yml` + `infra/`):**
   - Update `.github/workflows/deploy.yml` to bind `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `GRAPH_MAILBOX_ADDRESS`, and `TEAMS_WEBHOOK_URL` from GCP Secret Manager onto `shadowbook-api` (once secrets exist in `shadowbook-app`), and include both Cloud Run URL aliases in `CORS_ORIGINS`.
   - Document/script `gcloud scheduler jobs create http` commands (or idempotent `scripts/setup_scheduler.sh`) for:
     - `shadowbook-daily-digest` → daily 07:30 ET → `POST ${API_URL}/api/jobs/daily-digest`
     - `shadowbook-radar-refresh` → every 6 hours → `POST ${API_URL}/api/jobs/radar-refresh`
     - `shadowbook-graph-renew` → daily 03:00 UTC → `POST ${API_URL}/api/jobs/graph-subscription-renew`
     - Auth: `X-Webhook-Secret` sourced from Secret Manager (or Cloud Scheduler OIDC token validated at API boundary).

---

## 4. Suggested Phase 2 PR Execution Plan

Follow the same disciplined Phase 1 workflow (`git worktree` per PR, `./scripts/gen-openapi.sh`, `./scripts/verify.sh`, Neon PR branch `integration-tests`, **mandatory visible GitHub code review threads resolved before every merge**):

1. **PR #8 (`feat/phase2-subscriptions-crud-ui`):** Subscriptions API (`GET/POST/PATCH/DELETE` + `/test` with URL redaction & SSRF allowlist), `/subscriptions` Zinc UI page, and integration tests.
2. **PR #9 (`feat/phase2-live-graph-teams`):** Microsoft Graph `validationToken` handshake, `clientState` auth, `$select`-only message fetch (zero `/attachments` access), attachment auto-rejection auto-reply, `POST /api/jobs/graph-subscription-renew`, real-time breach alert dispatch from triage, and full `respx` integration tests.
3. **PR #10 (`ops/phase2-deploy-scheduler`):** Wire Phase 2 GCP Secret Manager bindings into `.github/workflows/deploy.yml`, add `scripts/setup_scheduler.sh` for GCP Cloud Scheduler jobs, and run live Outlook + Teams E2E verification once credentials are provisioned.

---

## 5. Non-Negotiable Guardrails & Review Checklist

Before merging any Phase 2 PR, verify every item:
- [ ] **100% Public-Data Invariant:** Zero `UploadFile`, zero `<input type="file">`, Graph integration NEVER calls `/attachments`, and any inbound email with attachments/inline MIME payloads is auto-rejected before persistence.
- [ ] **Least-Privilege Mailbox Scoping:** `ApplicationAccessPolicy` restricts the Entra ID app strictly to `GRAPH_MAILBOX_ADDRESS`.
- [ ] **SSRF & Secret Hygiene:** Teams webhooks strictly restricted to allowlisted Microsoft hosts with `follow_redirects=False`; secret webhook URLs never returned in API responses or logs; all feedback tokens scrubbed from Logfire.
- [ ] **Safe Links Safety:** `GET /api/feedback` remains strictly read-only; DB mutations only happen on `POST`.
- [ ] **Contracts & CI:** `./scripts/verify.sh` 100% green (`ruff`, `pyright`, `lint-imports`, `pytest`, `lint-invariants.py`, OpenAPI drift, `biome`, `tsc`, `knip`, `next build`) + ephemeral Neon PR branch `alembic check` & `integration-tests` passing.
- [ ] **Visible GitHub Reviews:** Every PR receives an independent review (CodeRabbit and/or fresh-context adversarial review) posted visibly as GitHub PR review threads, with every finding fixed, replied to with commit SHA, and resolved prior to merge.
- [ ] **Live Smoke Verification:** After deploy, run `PLAYWRIGHT_BASE_URL=<WEB_URL> pnpm test:e2e`, trigger a live dry-run/live test delivery to Outlook & Teams, confirm attachment rejection with a test email carrying a dummy attachment, and verify one-click feedback confirmation lands in `/evals`.
