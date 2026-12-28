#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> Exporting FastAPI OpenAPI schema"
(cd "$ROOT_DIR/apps/api" && uv run python scripts/export_openapi.py)

echo "==> Generating TypeScript OpenAPI types"
(cd "$ROOT_DIR/apps/web" && pnpm gen:api)
