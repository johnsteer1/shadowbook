"""Access-gate cookie authentication routes."""

from __future__ import annotations

import hmac

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status

from shadowbook.api.auth import (
    clear_access_cookie,
    is_request_unlocked,
    set_access_cookie,
)
from shadowbook.config import Settings, get_settings
from shadowbook.schemas.auth import AccessStatusResponse, UnlockRequest, UnlockResponse

router = APIRouter(prefix="/auth", tags=["auth"])


@router.get("/status", response_model=AccessStatusResponse, operation_id="getAccessStatus")
async def get_access_status(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> AccessStatusResponse:
    """Return whether paid triggers are currently unlocked for this browser session."""
    return AccessStatusResponse(
        unlocked=is_request_unlocked(request, settings),
        gate_configured=bool(settings.app_access_code),
    )


@router.post("/unlock", response_model=UnlockResponse, operation_id="unlockAccess")
async def unlock_access(
    payload: UnlockRequest,
    response: Response,
    settings: Settings = Depends(get_settings),
) -> UnlockResponse:
    """Validate APP_ACCESS_CODE and issue an HTTP-only signed access cookie."""
    if not settings.app_access_code:
        set_access_cookie(response, settings)
        return UnlockResponse(unlocked=True, message="Access gate not configured; unlocked.")

    if not hmac.compare_digest(payload.access_code.strip(), settings.app_access_code.strip()):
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
