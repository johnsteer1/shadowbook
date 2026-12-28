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
    if any(ch in candidate for ch in ("\r", "\n", "\t")):
        raise ValueError(f"Invalid public URL (contains control whitespace): {candidate}")
    # Percent-encode bare spaces in legacy/PDF paths while rejecting whitespace inside host.
    normalized = candidate.replace(" ", "%20")
    if len(normalized) > max_length:
        raise ValueError(f"URL must be at most {max_length} characters.")
    parsed = urlsplit(normalized)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
        raise ValueError(f"Invalid public URL (must be http/https with host): {candidate}")
    if "%20" in parsed.netloc:
        raise ValueError(f"Invalid public URL (whitespace in host): {candidate}")
    return normalized


class HealthResponse(BaseModel):
    """Health check response."""

    status: str
    service: str
    version: str
    database_connected: bool
    timestamp: datetime
