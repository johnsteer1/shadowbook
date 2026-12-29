"""Access-gate cookie authentication routes."""

from __future__ import annotations

import hashlib
import hmac
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.api.auth import (
    clear_access_cookie,
    is_request_unlocked,
    set_access_cookie,
)
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import ApiUsageLedger
from shadowbook.db.session import get_db
from shadowbook.schemas.auth import AccessStatusResponse, UnlockRequest, UnlockResponse

router = APIRouter(prefix="/auth", tags=["auth"])

_MAX_FAILED_UNLOCK_ATTEMPTS = 10
# Ceiling across all callers. The API is publicly reachable, so a caller that skips the web app
# can still choose its own per-client key; this limit does not depend on request headers.
_MAX_FAILED_UNLOCK_ATTEMPTS_TOTAL = 50
_UNLOCK_WINDOW_MINUTES = 15
# Serializes attempts so a parallel burst cannot all pass the check before failures are recorded.
_UNLOCK_LOCK_KEY = 738_219_402


def _client_ip_hash(request: Request) -> str:
    """Hash the caller's address as recorded by our infrastructure, not as claimed by the caller.

    Cloud Run appends the connecting address to X-Forwarded-For. Via the web app that yields
    `<caller-supplied...>, <client>, <web app>`, so the client is second from the right.
    """
    hops = [h.strip() for h in request.headers.get("x-forwarded-for", "").split(",") if h.strip()]
    raw_ip = hops[-2] if len(hops) >= 2 else (hops[0] if hops else "")
    if not raw_ip and request.client is not None:
        raw_ip = request.client.host
    return hashlib.sha256((raw_ip or "unknown").encode("utf-8")).hexdigest()[:24]


@router.get("/status", response_model=AccessStatusResponse, operation_id="getAccessStatus")
async def get_access_status(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> AccessStatusResponse:
    """Return whether paid triggers are currently unlocked for this browser session."""
    return AccessStatusResponse(
        unlocked=is_request_unlocked(request, settings),
        gate_configured=bool(settings.app_access_code.strip()),
    )


@router.post("/unlock", response_model=UnlockResponse, operation_id="unlockAccess")
async def unlock_access(
    payload: UnlockRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> UnlockResponse:
    """Validate APP_ACCESS_CODE (with DB-backed rate limiting) and issue signed cookie."""
    if not settings.app_access_code.strip():
        if settings.is_production:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Paid triggers are locked: APP_ACCESS_CODE is not configured.",
            )
        set_access_cookie(response, settings)
        return UnlockResponse(unlocked=True, message="Access gate not configured; unlocked.")

    ip_hash = _client_ip_hash(request)
    cutoff = datetime.now(tz=UTC) - timedelta(minutes=_UNLOCK_WINDOW_MINUTES)
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _UNLOCK_LOCK_KEY})
    total_failures, client_failures = (
        await db.execute(
            select(
                func.count(ApiUsageLedger.id),
                func.count(ApiUsageLedger.id).filter(ApiUsageLedger.model_or_sku == ip_hash),
            ).where(
                ApiUsageLedger.service == "auth_unlock_fail",
                ApiUsageLedger.recorded_at >= cutoff,
            )
        )
    ).one()
    if (
        client_failures >= _MAX_FAILED_UNLOCK_ATTEMPTS
        or total_failures >= _MAX_FAILED_UNLOCK_ATTEMPTS_TOTAL
    ):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many failed access attempts. Please try again later.",
        )

    provided = payload.access_code.strip().encode("utf-8")
    expected = settings.app_access_code.strip().encode("utf-8")
    if not hmac.compare_digest(provided, expected):
        db.add(
            ApiUsageLedger(
                service="auth_unlock_fail",
                endpoint="/api/auth/unlock",
                model_or_sku=ip_hash,
                units=1.0,
                estimated_cost_usd=0.0,
                latency_ms=0,
                status_code=status.HTTP_403_FORBIDDEN,
                metadata_json={},
            )
        )
        await db.commit()
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid access code.",
        )

    set_access_cookie(response, settings)
    return UnlockResponse(unlocked=True, message="Paid triggers unlocked.")


@router.post("/logout", response_model=UnlockResponse, operation_id="logoutAccess")
async def logout_access(response: Response) -> UnlockResponse:
    """Clear the HTTP-only access cookie."""
    clear_access_cookie(response)
    return UnlockResponse(unlocked=False, message="Session locked.")
