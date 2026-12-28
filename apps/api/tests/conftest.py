"""Shared pytest fixtures for Shadowbook API tests."""

from __future__ import annotations

import os
from collections.abc import AsyncIterator

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from shadowbook.config import Settings, get_settings, normalize_async_database_url
from shadowbook.db.base import Base
from shadowbook.db.session import get_db
from shadowbook.main import create_app


@pytest.fixture
def test_settings() -> Settings:
    """Deterministic settings for tests (never hits external APIs)."""
    return Settings(
        environment="test",
        database_url=os.environ.get("DATABASE_URL", "sqlite+aiosqlite:///:memory:"),
        openrouter_api_key="test-openrouter-key",
        parallel_api_key="test-parallel-key",
        parallel_daily_spend_cap_usd=10.0,
        app_access_code="test-secret-code",
        webhook_secret="test-webhook-secret",
        logfire_token="",
    )


@pytest.fixture
async def db_session(test_settings: Settings) -> AsyncIterator[AsyncSession]:
    """Yield an async database session against SQLite (unit) or Postgres (CI)."""
    use_postgres = os.environ.get("SHADOWBOOK_INTEGRATION_DB") == "1"
    raw_url = test_settings.database_url if use_postgres else "sqlite+aiosqlite:///:memory:"
    url, connect_args = normalize_async_database_url(raw_url)
    engine = create_async_engine(url, connect_args=connect_args)

    if not use_postgres:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    else:
        table_names = ", ".join(f'"{t}"' for t in Base.metadata.tables)
        async with engine.begin() as conn:
            await conn.execute(text(f"TRUNCATE TABLE {table_names} RESTART IDENTITY CASCADE"))

    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session
        await session.rollback()

    if use_postgres:
        table_names = ", ".join(f'"{t}"' for t in Base.metadata.tables)
        async with engine.begin() as conn:
            await conn.execute(text(f"TRUNCATE TABLE {table_names} RESTART IDENTITY CASCADE"))

    await engine.dispose()


@pytest.fixture
async def api_client(
    db_session: AsyncSession,
    test_settings: Settings,
) -> AsyncIterator[httpx.AsyncClient]:
    """Yield an ASGI httpx AsyncClient wired to the test DB session and settings."""
    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    def _override_settings() -> Settings:
        return test_settings

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = _override_settings

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client
