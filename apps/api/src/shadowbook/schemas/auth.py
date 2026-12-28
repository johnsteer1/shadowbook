"""Access-gate authentication schemas."""

from __future__ import annotations

from pydantic import BaseModel, Field


class UnlockRequest(BaseModel):
    """Request payload to unlock paid triggers with APP_ACCESS_CODE."""

    access_code: str = Field(min_length=1, max_length=256)


class UnlockResponse(BaseModel):
    """Response confirming paid-trigger cookie activation."""

    unlocked: bool
    message: str


class AccessStatusResponse(BaseModel):
    """Current access gate state for the caller."""

    unlocked: bool
    gate_configured: bool
