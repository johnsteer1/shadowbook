# Shadowbook — Agent & Engineering Guide

Shadowbook is an open-source, 100% public-data Real Estate Deal Intelligence & Alt-Data Agent.

## Repository Layout
- `apps/api/` — Python 3.12+ (`uv`), FastAPI, Pydantic AI, SQLAlchemy 2.0 async + Alembic, Logfire. Sole owner of Neon Postgres (11 tables).
- `apps/web/` — Next.js App Router, TypeScript, Tailwind v4, shadcn/ui Zinc institutional theme, Recharts. Talks exclusively to `apps/api` via generated OpenAPI types (`src/lib/api/schema.d.ts` + `openapi-fetch`) and `/api/[...path]` proxy.
- `scripts/` — `verify.sh`, `lint-invariants.py`, `gen-openapi.sh`, `seed_showcase.py`.
- `infra/` — `Dockerfile.api`, `Dockerfile.web`.

## Non-Negotiable Invariants (Enforced by CI & `scripts/lint-invariants.py`)
1. **100% Public Data Only:** Zero `<input type="file">` in `apps/web`, zero FastAPI `UploadFile` in `apps/api`, and inbound email attachments are always auto-rejected.
2. **Parallel API Isolation:** All HTTP calls to `api.parallel.ai` MUST live strictly in `apps/api/src/shadowbook/parallel/client.py`, logging every call to `api_usage_ledger` and enforcing the daily spend cap.
3. **Database Ownership:** Only `apps/api` touches Postgres via SQLAlchemy 2.0 async models (`apps/api/src/shadowbook/db/models.py`) and Alembic migrations. Never query Postgres from `apps/web`.
4. **Pydantic AI Discipline:** Use `Agent(model, deps_type=ShadowDeps, output_type=..., instructions=...)`, serialize message histories via `ModelMessagesTypeAdapter`, and test deterministically with `TestModel`/`FunctionModel` + `respx` in CI.
5. **Models (OpenRouter):** `LLM_MODEL_STRONG=openrouter:google/gemini-4-neon` (medium reasoning), `LLM_MODEL_FAST=openrouter:deepseek/deepseek-v4.1-flash-1214`.
6. **Observability:** `logfire.configure(send_to_logfire="if-token-present")` with Pydantic AI, FastAPI, and HTTPX instrumentation.
7. **Access Model:** Read-only routes (`/`, `/twins/[slug]`, `/radar`, `/evals`, `/briefs/[id]`) are open; paid triggers (`/api/screen`, promote-to-twin, deep research) require the signed `APP_ACCESS_CODE` HTTP-only cookie (`require_paid_access`).
8. **Type-Safe API Contract:** Whenever FastAPI routes or schemas change, regenerate `apps/api/openapi.json` and `apps/web/src/lib/api/schema.d.ts` via `./scripts/gen-openapi.sh`. CI fails on drift.
9. **Secrets Hygiene:** Never commit, log, or print secrets, API keys, or `.env` values.

## Verification Command
Run `./scripts/verify.sh` before every commit/PR. It executes:
- Python: `ruff check`, `ruff format --check`, `pyright`, `lint-imports`, `pytest`
- Contracts: `scripts/lint-invariants.py`, OpenAPI schema/TS drift check
- Web: `biome check`, `tsc --noEmit`, `knip`, `next build`

## Architecture Boundaries (enforced by `import-linter`)
- `shadowbook.db` → leaf layer (no imports from `api`, `agents`, `parallel`, `services`)
- `shadowbook.parallel` → may import `config`, `db`, `schemas`; never `api` or `agents`
- `shadowbook.agents` → may import `config`, `db`, `schemas`, `parallel`; never `api`
- `shadowbook.api` → orchestrates routes, auth, and services/agents

## Design Engineering & Frontend Quality (Shared Skill)
- **Single source of truth:** `.agents/skills/design-engineer/SKILL.md` (shared by coding agents and CI review via `.coderabbit.yaml`).
- For **any** feature, enhancement, refactor, or bug fix touching `apps/web/**`, read and apply `.agents/skills/design-engineer/SKILL.md` before designing and again as a self-review before finishing (perceived speed / `loading.tsx`, 60fps scroll & render performance, URL-backed state, laptop layout balance, scannable hierarchy).
