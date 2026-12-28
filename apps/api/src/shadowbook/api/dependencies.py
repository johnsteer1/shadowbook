"""Shared FastAPI dependencies for Parallel client and testable agent model overrides."""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import Depends
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.config import Settings, get_settings
from shadowbook.db.session import get_db
from shadowbook.parallel.client import ParallelClient


async def get_parallel_client(
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AsyncIterator[ParallelClient]:
    """Yield a scoped ParallelClient bound to the request DB session and close it on exit."""
    client = ParallelClient(db=db, settings=settings)
    try:
        yield client
    finally:
        await client.aclose()


def get_triage_model_override() -> Model | str | None:
    """Return optional Pydantic AI model override for deterministic triage testing."""
    return None
