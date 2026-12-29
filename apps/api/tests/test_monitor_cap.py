"""Tests for the cap on live Parallel monitors."""

from __future__ import annotations

import asyncio
import itertools
import os
from collections.abc import AsyncIterator

import httpx
import pytest
import respx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shadowbook.api.dependencies import get_accounting_session_factory
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import Monitor, Twin
from shadowbook.db.session import get_db
from shadowbook.main import create_app


async def _promote(client: httpx.AsyncClient, name: str, *, register: bool = True) -> int:
    res = await client.post(
        "/api/twins/promote",
        json={
            "name": name,
            "asset_class": "Industrial",
            "market": "Houston, TX",
            "thesis_summary": "Public permit tracking.",
            "register_parallel_monitor": register,
        },
    )
    return res.status_code


def _mock_registration() -> respx.Route:
    ids = itertools.count(1)
    return respx.post("https://api.parallel.ai/v1/monitors").mock(
        side_effect=lambda _request: httpx.Response(
            201, json={"monitor_id": f"monitor_{next(ids)}"}
        )
    )


@respx.mock
async def test_cap_counts_only_live_monitors(
    api_client: httpx.AsyncClient, db_session: AsyncSession, test_settings: Settings
) -> None:
    test_settings.max_active_parallel_monitors = 2
    twin = Twin(slug="seed", name="Seed", asset_class="Office", market="NYC", thesis_summary="x")
    db_session.add(twin)
    await db_session.flush()
    for parallel_id, status in [
        ("mon_showcase_demo", "active"),
        ("monitor_old", "cancelled"),
        (None, "unregistered"),
        (None, "active"),  # Saved before unregistered monitors had their own status.
    ]:
        db_session.add(
            Monitor(
                twin_id=twin.id, parallel_monitor_id=parallel_id, name="m", query="q", status=status
            )
        )
    await db_session.commit()
    route = _mock_registration()
    await api_client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})

    assert [await _promote(api_client, f"Park {i}") for i in range(3)] == [201, 201, 429]
    assert route.call_count == 2
    # The refused promotion leaves no half-created twin, and unregistered twins stay available.
    assert await db_session.scalar(select(func.count(Twin.id)).where(Twin.name == "Park 2")) == 0
    assert await _promote(api_client, "Park 2", register=False) == 201


@pytest.mark.skipif(
    os.environ.get("SHADOWBOOK_INTEGRATION_DB") != "1", reason="needs Postgres advisory locks"
)
@respx.mock
async def test_concurrent_registrations_cannot_exceed_cap(
    db_session_factory: async_sessionmaker[AsyncSession], test_settings: Settings
) -> None:
    test_settings.max_active_parallel_monitors = 2
    route = _mock_registration()

    async def _session_per_request() -> AsyncIterator[AsyncSession]:
        async with db_session_factory() as session:
            yield session

    app = create_app(enable_telemetry=False)
    app.dependency_overrides[get_db] = _session_per_request
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: db_session_factory
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as client:
        await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        results = await asyncio.gather(*(_promote(client, f"Park {i}") for i in range(5)))

    assert sorted(results) == [201, 201, 429, 429, 429]
    assert route.call_count == 2
