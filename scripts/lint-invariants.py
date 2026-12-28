#!/usr/bin/env python3
"""Static architectural & safety invariant checker for Shadowbook."""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
API_SRC = REPO_ROOT / "apps" / "api" / "src"
WEB_SRC = REPO_ROOT / "apps" / "web" / "src"
WEB_PKG = REPO_ROOT / "apps" / "web" / "package.json"
AGENTS_MD = REPO_ROOT / "AGENTS.md"

ALLOWED_PARALLEL_FILES = {
    API_SRC / "shadowbook" / "parallel" / "client.py",
    API_SRC / "shadowbook" / "config.py",
}

FORBIDDEN_WEB_DB_PACKAGES = [
    '"pg"',
    '"postgres"',
    '"prisma"',
    '"@prisma/client"',
    '"drizzle-orm"',
    '"@neondatabase/serverless"',
]

# Guard against accidental proprietary/confidential boilerplate or upload leaks.
FILE_INPUT_PATTERNS = [
    re.compile(r"<input[^>]*type\s*=\s*['\"]file['\"]", re.IGNORECASE),
    re.compile(r"\btype\s*=\s*['\"]file['\"]", re.IGNORECASE),
    re.compile(r"\btype\s*=\s*\{\s*['\"`]file['\"`]\s*\}", re.IGNORECASE),
]

UPLOAD_FILE_PATTERN = re.compile(r"\bUploadFile\b")
PARALLEL_URL_PATTERN = re.compile(r"api\.parallel\.ai", re.IGNORECASE)
PROPRIETARY_PATTERN = re.compile(
    r"\b(CONFIDENTIAL\s+OFFERING\s+MEMORANDUM|PROPRIETARY\s+AND\s+CONFIDENTIAL|INTERNAL\s+USE\s+ONLY)\b",
    re.IGNORECASE,
)


def iter_files(root: Path, suffixes: tuple[str, ...]) -> list[Path]:
    if not root.exists():
        return []
    return sorted(
        p
        for p in root.rglob("*")
        if p.is_file()
        and p.suffix in suffixes
        and "node_modules" not in p.parts
        and ".next" not in p.parts
        and ".venv" not in p.parts
    )


def main() -> int:
    errors: list[str] = []

    # 1. AGENTS.md < 120 lines
    if not AGENTS_MD.exists():
        errors.append("AGENTS.md is missing.")
    else:
        line_count = len(AGENTS_MD.read_text(encoding="utf-8").splitlines())
        if line_count >= 120:
            errors.append(f"AGENTS.md has {line_count} lines; must be strictly < 120 lines.")

    # 2. Zero UploadFile in apps/api/src
    for path in iter_files(API_SRC, (".py",)):
        text = path.read_text(encoding="utf-8")
        if UPLOAD_FILE_PATTERN.search(text):
            errors.append(
                f"Forbidden FastAPI UploadFile reference in {path.relative_to(REPO_ROOT)}"
            )
        if PARALLEL_URL_PATTERN.search(text) and path not in ALLOWED_PARALLEL_FILES:
            errors.append(
                f"Parallel API URL must live strictly in parallel/client.py: "
                f"{path.relative_to(REPO_ROOT)}"
            )
        if PROPRIETARY_PATTERN.search(text):
            errors.append(
                f"Forbidden proprietary/confidential marker in {path.relative_to(REPO_ROOT)}"
            )

    # 3. Zero <input type="file"> in apps/web/src
    for path in iter_files(WEB_SRC, (".ts", ".tsx", ".js", ".jsx")):
        text = path.read_text(encoding="utf-8")
        for pat in FILE_INPUT_PATTERNS:
            if pat.search(text):
                errors.append(
                    f"Forbidden file input detected in {path.relative_to(REPO_ROOT)}"
                )
        if PARALLEL_URL_PATTERN.search(text):
            errors.append(
                f"Parallel API must never be called from apps/web: {path.relative_to(REPO_ROOT)}"
            )
        if PROPRIETARY_PATTERN.search(text):
            errors.append(
                f"Forbidden proprietary/confidential marker in {path.relative_to(REPO_ROOT)}"
            )

    # 4. Web must never install direct Postgres/ORM clients
    if WEB_PKG.exists():
        pkg_text = WEB_PKG.read_text(encoding="utf-8")
        for banned in FORBIDDEN_WEB_DB_PACKAGES:
            if banned in pkg_text:
                errors.append(f"apps/web/package.json must not depend on DB driver {banned}")

    if errors:
        print("Shadowbook invariant check FAILED:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("Shadowbook invariants OK.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
