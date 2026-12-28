"""Common API response schemas and shared validators."""

from __future__ import annotations

from datetime import datetime
from urllib.parse import urlsplit

from pydantic import BaseModel

MAX_URL_LENGTH = 2048


def validate_http_url(raw: str, *, max_length: int = MAX_URL_LENGTH) -> str:
    """Validate an http(s) URL via urlsplit with non-empty netloc and max length."""
    candidate = raw.strip()
    if not candidate or len(candidate) > max_length:
        raise ValueError(f"URL must be non-empty and at most {max_length} characters.")
    if any(ch.isspace() for ch in candidate):
        raise ValueError(f"Invalid public URL (contains whitespace): {candidate}")
    parsed = urlsplit(candidate)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Invalid public URL (must be http/https with host): {candidate}")
    return candidate


class HealthResponse(BaseModel):
    """Health check response."""

    status: str
    service: str
    version: str
    database_connected: bool
    timestamp: datetime
