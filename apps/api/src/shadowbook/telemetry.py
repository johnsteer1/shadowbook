"""Logfire observability configuration."""

from __future__ import annotations

from typing import TYPE_CHECKING

import logfire

if TYPE_CHECKING:
    from fastapi import FastAPI

_configured = False


def configure_telemetry(app: FastAPI | None = None) -> None:
    """Configure Logfire once and instrument Pydantic AI, HTTPX, and optionally FastAPI."""
    global _configured
    if not _configured:
        logfire.configure(send_to_logfire="if-token-present")
        logfire.instrument_pydantic_ai()
        logfire.instrument_httpx()
        _configured = True

    if app is not None:
        logfire.instrument_fastapi(app)
