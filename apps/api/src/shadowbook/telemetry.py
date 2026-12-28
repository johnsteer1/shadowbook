"""Logfire observability configuration."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

import logfire

if TYPE_CHECKING:
    from fastapi import FastAPI
    from starlette.requests import Request
    from starlette.websockets import WebSocket

_configured = False
_SENSITIVE_PATHS = frozenset(
    {
        "/api/auth/unlock",
        "/api/feedback",
        "/api/feedback/confirm",
        "/api/webhooks/teams",
    }
)
_TOKEN_SCRUB_PATTERN = r"(?i:(?:^|[?&._-])token(?:$|[=._-]))"


def _redact_sensitive_attributes(
    request: Request | WebSocket,
    attributes: dict[str, Any],
) -> dict[str, Any]:
    """Strip sensitive payload and token arguments from Logfire FastAPI spans."""
    if request.url.path in _SENSITIVE_PATHS:
        values = attributes.get("values")
        if isinstance(values, dict):
            redacted_values = dict(values)
            redacted_values.pop("payload", None)
            redacted_values.pop("token", None)
            attributes = {**attributes, "values": redacted_values}
    return attributes


def configure_telemetry(app: FastAPI | None = None) -> None:
    """Configure Logfire once and instrument Pydantic AI, HTTPX, and optionally FastAPI."""
    global _configured
    if not _configured:
        logfire.configure(
            send_to_logfire="if-token-present",
            scrubbing=logfire.ScrubbingOptions(extra_patterns=[_TOKEN_SCRUB_PATTERN]),
        )
        logfire.instrument_pydantic_ai()
        logfire.instrument_httpx()
        _configured = True

    if app is not None:
        logfire.instrument_fastapi(app, request_attributes_mapper=_redact_sensitive_attributes)
