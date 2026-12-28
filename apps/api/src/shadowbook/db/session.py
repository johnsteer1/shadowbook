"""Async SQLAlchemy engine and session management."""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from shadowbook.config import get_settings, normalize_async_database_url

_engine: AsyncEngine | None = None
_session_factory: async_sessionmaker[AsyncSession] | None = None
_accounting_engine: AsyncEngine | None = None
_accounting_session_factory: async_sessionmaker[AsyncSession] | None = None


def _create_engine(*, pool_size: int, max_overflow: int) -> AsyncEngine:
    settings = get_settings()
    url, connect_args = normalize_async_database_url(settings.database_url)
    kwargs: dict[str, object] = {
        "pool_pre_ping": True,
        "connect_args": connect_args,
    }
    if not url.startswith("sqlite"):
        kwargs["pool_size"] = pool_size
        kwargs["max_overflow"] = max_overflow
    return create_async_engine(url, **kwargs)  # type: ignore[arg-type]


def get_engine() -> AsyncEngine:
    """Return lazily initialized async SQLAlchemy engine."""
    global _engine
    if _engine is None:
        _engine = _create_engine(pool_size=5, max_overflow=10)
    return _engine


def get_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return lazily initialized async session maker."""
    global _session_factory
    if _session_factory is None:
        _session_factory = async_sessionmaker(
            bind=get_engine(),
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _session_factory


def get_dedicated_accounting_session_factory() -> async_sessionmaker[AsyncSession]:
    """Return an isolated session maker for millisecond-scoped spend accounting writes.

    Using a separate small pool ensures short-lived spend reservations never deadlock
    against an exhausted request connection pool.
    """
    global _accounting_engine, _accounting_session_factory
    if _accounting_session_factory is None:
        _accounting_engine = _create_engine(pool_size=2, max_overflow=3)
        _accounting_session_factory = async_sessionmaker(
            bind=_accounting_engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )
    return _accounting_session_factory


async def get_db() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency yielding an async database session."""
    factory = get_session_factory()
    async with factory() as session:
        yield session


async def dispose_engine() -> None:
    """Close and reset cached engines/session factories (lifespan shutdown or tests)."""
    global _engine, _session_factory, _accounting_engine, _accounting_session_factory
    if _engine is not None:
        await _engine.dispose()
        _engine = None
    _session_factory = None
    if _accounting_engine is not None:
        await _accounting_engine.dispose()
        _accounting_engine = None
    _accounting_session_factory = None
