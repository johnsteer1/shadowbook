"""Health check routes."""

from __future__ import annotations

from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook import __version__
from shadowbook.db.session import get_db
from shadowbook.schemas.common import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse, operation_id="getHealth")
async def get_health(db: AsyncSession = Depends(get_db)) -> HealthResponse:
    """Report service and database connectivity status."""
    db_ok = False
    try:
        await db.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    return HealthResponse(
        status="ok" if db_ok else "degraded",
        service="shadowbook-api",
        version=__version__,
        database_connected=db_ok,
        timestamp=datetime.now(tz=UTC),
    )
