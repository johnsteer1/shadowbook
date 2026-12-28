# Shadowbook

Open-source, 100% public-data **Always-On Real Estate Deal Intelligence & Alt-Data Agent**.

## Architecture
- **`apps/api`**: Python 3.12+ (`uv`), FastAPI, Pydantic AI, SQLAlchemy 2.0 async + Alembic (Neon Postgres), Logfire.
- **`apps/web`**: Next.js App Router, TypeScript, Tailwind v4, shadcn/ui Zinc institutional theme, Recharts, OpenAPI-generated typed client.

## Quickstart
```bash
cp .env.example .env.local
docker compose up --build
```

## Verification
```bash
./scripts/verify.sh
```
