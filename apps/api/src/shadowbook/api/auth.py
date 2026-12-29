"""HTTP-only signed cookie gate for paid triggers (APP_ACCESS_CODE)."""

from __future__ import annotations

import hashlib
import hmac

from fastapi import Depends, HTTPException, Request, Response, status

from shadowbook.config import Settings, get_settings

ACCESS_COOKIE_NAME = "shadowbook_access"
_COOKIE_PAYLOAD = "shadowbook:paid-access:v1"


def _signing_key(settings: Settings) -> bytes:
    secret = settings.webhook_secret or settings.app_access_code or "shadowbook-dev-key"
    return hashlib.sha256(f"{secret}:{settings.app_access_code}".encode()).digest()


def make_access_cookie_value(settings: Settings) -> str:
    """Generate a deterministic HMAC-SHA256 signed token bound to APP_ACCESS_CODE."""
    sig = hmac.new(
        _signing_key(settings), _COOKIE_PAYLOAD.encode("utf-8"), hashlib.sha256
    ).hexdigest()
    return f"v1.{sig}"


def verify_access_cookie(cookie_value: str | None, settings: Settings) -> bool:
    """Verify the signed access cookie.

    A missing APP_ACCESS_CODE leaves paid triggers open for local development only; in
    production it locks them for everyone.
    """
    if not settings.app_access_code.strip():
        return not settings.is_production
    if not cookie_value:
        return False
    expected = make_access_cookie_value(settings)
    return hmac.compare_digest(cookie_value, expected)


def set_access_cookie(response: Response, settings: Settings) -> None:
    """Attach the signed HTTP-only cookie to a FastAPI response."""
    response.set_cookie(
        key=ACCESS_COOKIE_NAME,
        value=make_access_cookie_value(settings),
        httponly=True,
        secure=settings.is_production,
        samesite="lax",
        max_age=60 * 60 * 24 * 14,
        path="/",
    )


def clear_access_cookie(response: Response) -> None:
    """Remove the access cookie."""
    response.delete_cookie(key=ACCESS_COOKIE_NAME, path="/")


def is_request_unlocked(request: Request, settings: Settings) -> bool:
    """Return True if the request carries a valid signed access cookie or the dev gate is unset."""
    cookie_value = request.cookies.get(ACCESS_COOKIE_NAME)
    return verify_access_cookie(cookie_value, settings)


async def require_paid_access(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> None:
    """FastAPI dependency enforcing APP_ACCESS_CODE HTTP-only cookie on paid endpoints."""
    if settings.is_production and not settings.app_access_code.strip():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Paid triggers are locked: APP_ACCESS_CODE is not configured.",
        )
    if not is_request_unlocked(request, settings):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=(
                "Paid trigger requires valid Shadowbook access cookie. Unlock via /api/auth/unlock."
            ),
        )
