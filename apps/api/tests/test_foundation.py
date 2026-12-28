"""Foundation tests: 11-table schema, auth cookie gate, ParallelClient, and Pydantic AI harness."""

from __future__ import annotations

import httpx
import pytest
import respx
from pydantic import BaseModel
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.agents.base import deserialize_messages, record_agent_run, serialize_messages
from shadowbook.agents.deps import ShadowDeps
from shadowbook.config import Settings
from shadowbook.db.base import Base
from shadowbook.db.models import (
    AgentRun,
    ApiUsageLedger,
    Event,
    Hypothesis,
    HypothesisHistory,
    Twin,
)
from shadowbook.parallel.client import ParallelClient, SpendCapExceededError


def test_eleven_tables_registered() -> None:
    """Assert the locked 11-table Neon Postgres schema is fully registered."""
    expected = {
        "twins",
        "hypotheses",
        "hypothesis_history",
        "monitors",
        "events",
        "agent_runs",
        "feedback",
        "public_entities",
        "alt_data_snapshots",
        "api_usage_ledger",
        "subscriptions",
    }
    assert set(Base.metadata.tables.keys()) == expected


async def test_health_endpoints(api_client: httpx.AsyncClient) -> None:
    """Health endpoints return 200 and confirm DB connectivity."""
    r1 = await api_client.get("/healthz")
    assert r1.status_code == 200
    assert r1.json()["status"] == "ok"

    r2 = await api_client.get("/api/health")
    assert r2.status_code == 200
    body = r2.json()
    assert body["status"] == "ok"
    assert body["database_connected"] is True


async def test_access_gate_cookie_lifecycle(api_client: httpx.AsyncClient) -> None:
    """Verify APP_ACCESS_CODE HTTP-only cookie unlock, reject, and logout flow."""
    s0 = await api_client.get("/api/auth/status")
    assert s0.status_code == 200
    assert s0.json() == {"unlocked": False, "gate_configured": True}

    bad = await api_client.post("/api/auth/unlock", json={"access_code": "wrong-code"})
    assert bad.status_code == 403

    ok = await api_client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
    assert ok.status_code == 200
    assert ok.json()["unlocked"] is True
    assert "shadowbook_access" in ok.cookies

    s1 = await api_client.get("/api/auth/status")
    assert s1.json()["unlocked"] is True

    out = await api_client.post("/api/auth/logout")
    assert out.status_code == 200
    assert out.json()["unlocked"] is False


async def test_twins_read_routes(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
) -> None:
    """List and fetch Deal Digital Twins with hypothesis rollups and history."""
    twin = Twin(
        slug="austin-domain-industrial-test",
        name="Domain Logistics Park",
        asset_class="Industrial",
        market="Austin, TX",
        submarket="North Tech Corridor",
        is_showcase=True,
        thesis_summary="Public-permit tracked last-mile industrial thesis.",
        public_source_urls=["https://example.org/permits/austin"],
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="Industrial supply deliveries stay below 6% of inventory",
        category="supply",
        current_prob=0.62,
        breach_threshold=0.40,
        direction="below",
        status="monitoring",
    )
    db_session.add(hyp)
    await db_session.flush()

    hist = HypothesisHistory(
        hypothesis_id=hyp.id,
        previous_prob=0.68,
        new_prob=0.62,
        delta=-0.06,
        rationale="Two new municipal warehouse permits approved.",
    )
    event = Event(
        twin_id=twin.id,
        source="parallel_monitor",
        severity="watch",
        title="New municipal warehouse permit filing",
        summary="Public permit record filed in North Tech Corridor.",
    )
    db_session.add_all([hist, event])
    await db_session.flush()

    lst = await api_client.get("/api/twins", params={"showcase_only": "true"})
    assert lst.status_code == 200
    data = lst.json()
    assert data["total"] >= 1
    matching = [item for item in data["items"] if item["slug"] == twin.slug]
    assert len(matching) == 1
    assert matching[0]["hypothesis_count"] == 1
    assert matching[0]["event_count"] == 1

    detail = await api_client.get(f"/api/twins/{twin.slug}")
    assert detail.status_code == 200
    d = detail.json()
    assert d["slug"] == twin.slug
    assert len(d["hypotheses"]) == 1
    assert len(d["hypotheses"][0]["history"]) == 1
    assert len(d["events"]) == 1


@respx.mock
async def test_parallel_client_logs_usage_and_enforces_spend_cap(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """ParallelClient calls /v1/search, logs ApiUsageLedger, and blocks when cap hit."""
    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "search_test_123",
                "results": [
                    {
                        "url": "https://example.org/permit-1",
                        "title": "Public Permit Filing",
                        "excerpts": ["450,000 SF industrial facility approved."],
                    }
                ],
            },
        )
    )

    client = ParallelClient(settings=test_settings, db=db_session)
    try:
        res = await client.search(
            objective="Check industrial permits in Austin",
            search_queries=["Austin industrial permits"],
            mode="fast",
        )
        assert res.search_id == "search_test_123"
        assert len(res.results) == 1

        count = await db_session.scalar(
            select(func.count(ApiUsageLedger.id)).where(ApiUsageLedger.service == "parallel")
        )
        assert count == 1
    finally:
        await client.aclose()

    # Enforce spend cap when cap is tiny
    capped_settings = test_settings.model_copy(update={"parallel_daily_spend_cap_usd": 0.001})
    capped_client = ParallelClient(settings=capped_settings, db=db_session)
    try:
        with pytest.raises(SpendCapExceededError):
            await capped_client.search(
                objective="Should exceed spend cap",
                search_queries=["Austin permits"],
                mode="fast",
            )
    finally:
        await capped_client.aclose()


async def test_pydantic_ai_harness_and_message_roundtrip(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify Pydantic AI TestModel + ShadowDeps + ModelMessagesTypeAdapter persistence."""

    class ScreeningNote(BaseModel):
        headline: str
        risk_score: float

    agent = Agent(
        TestModel(),
        deps_type=ShadowDeps,
        output_type=ScreeningNote,
        instructions="Return a structured public-data real estate screening note.",
    )
    parallel = ParallelClient(settings=test_settings, db=db_session)
    try:
        deps = ShadowDeps(db=db_session, parallel=parallel, settings=test_settings)
        result = await agent.run("Screen public permits for Austin industrial.", deps=deps)
        assert isinstance(result.output, ScreeningNote)

        raw_messages = result.all_messages()
        serialized = serialize_messages(raw_messages)
        assert len(serialized) >= 2
        rehydrated = deserialize_messages(serialized)
        assert len(rehydrated) == len(raw_messages)

        run = await record_agent_run(
            db_session,
            agent_name="test_screener",
            model_name=test_settings.llm_model_fast,
            input_summary="Austin industrial public screen",
            output=result.output,
            messages=raw_messages,
            input_tokens=150,
            output_tokens=60,
            latency_ms=42,
        )
        saved = await db_session.get(AgentRun, run.id)
        assert saved is not None
        assert saved.agent_name == "test_screener"
        assert len(saved.messages_json) == len(serialized)
    finally:
        await parallel.aclose()
