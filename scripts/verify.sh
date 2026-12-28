#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "==> [1/4] Python lint, format, typecheck, import boundaries, tests"
(
  cd "$ROOT_DIR/apps/api"
  uv run ruff check .
  uv run ruff format --check .
  uv run pyright
  uv run lint-imports
  uv run pytest -v
  if [[ "${VERIFY_ALEMBIC:-0}" == "1" ]]; then
    uv run alembic check
  fi
)

echo "==> [2/4] Architectural & safety invariants"
python3 "$ROOT_DIR/scripts/lint-invariants.py"

echo "==> [3/4] OpenAPI -> TypeScript drift check"
TMP_OPENAPI="$(mktemp)"
TMP_DTS="$(mktemp)"
trap 'rm -f "$TMP_OPENAPI" "$TMP_DTS"' EXIT

cp "$ROOT_DIR/apps/api/openapi.json" "$TMP_OPENAPI"
cp "$ROOT_DIR/apps/web/src/lib/api/schema.d.ts" "$TMP_DTS"

"$ROOT_DIR/scripts/gen-openapi.sh" >/dev/null

if ! diff -u "$TMP_OPENAPI" "$ROOT_DIR/apps/api/openapi.json"; then
  echo "ERROR: apps/api/openapi.json is out of date. Run ./scripts/gen-openapi.sh" >&2
  exit 1
fi

if ! diff -u "$TMP_DTS" "$ROOT_DIR/apps/web/src/lib/api/schema.d.ts"; then
  echo "ERROR: apps/web/src/lib/api/schema.d.ts is out of date. Run ./scripts/gen-openapi.sh" >&2
  exit 1
fi
echo "OpenAPI contract is in sync."

echo "==> [4/4] Web lint, typecheck, knip, production build"
(
  cd "$ROOT_DIR/apps/web"
  pnpm lint
  pnpm typecheck
  pnpm knip
  pnpm build
)

echo "ALL CHECKS PASSED."
