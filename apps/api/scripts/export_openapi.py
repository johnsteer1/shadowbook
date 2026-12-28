"""Export deterministic FastAPI OpenAPI JSON schema without requiring a live DB."""

from __future__ import annotations

import json
from pathlib import Path

from shadowbook.main import create_app


def main() -> None:
    app = create_app(enable_telemetry=False)
    schema = app.openapi()
    out_path = Path(__file__).resolve().parent.parent / "openapi.json"
    out_path.write_text(json.dumps(schema, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(f"Wrote OpenAPI schema to {out_path}")


if __name__ == "__main__":
    main()
