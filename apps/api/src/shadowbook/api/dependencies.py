"""Shared FastAPI dependencies for Parallel client and testable agent model overrides."""

from __future__ import annotations

from collections.abc import AsyncIterator

from fastapi import Depends
from pydantic_ai.models import Model
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shadowbook.config import Settings, get_settings
from shadowbook.db.session import get_db, get_dedicated_accounting_session_factory
from shadowbook.parallel.client import ParallelClient


def get_accounting_session_factory() -> async_sessionmaker[AsyncSession] | None:
    """Return dedicated session factory for short-lived durable Parallel spend accounting.

    Overridable in tests (e.g., returning None for isolated in-memory SQLite unit tests).
    """
    return get_dedicated_accounting_session_factory()


async def get_parallel_client(
    db: AsyncSession = Depends(get_db),
    accounting_session_factory: async_sessionmaker[AsyncSession] | None = Depends(
        get_accounting_session_factory
    ),
    settings: Settings = Depends(get_settings),
) -> AsyncIterator[ParallelClient]:
    """Yield a scoped ParallelClient bound to durable accounting and close it on exit."""
    client = ParallelClient(
        db=db,
        accounting_session_factory=accounting_session_factory,
        settings=settings,
    )
    try:
        yield client
    finally:
        await client.aclose()


def get_triage_model_override() -> Model | str | None:
    """Return optional Pydantic AI model override for deterministic triage testing."""
    return None
