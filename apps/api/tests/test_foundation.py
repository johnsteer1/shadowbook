"""Foundation tests: 11-table schema, auth cookie gate, ParallelClient, and Pydantic AI harness."""

from __future__ import annotations

import ssl
from types import SimpleNamespace
from typing import cast

import httpx
import pytest
import respx
from pydantic import BaseModel
from pydantic_ai import Agent
from pydantic_ai.models.test import TestModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from shadowbook.agents.base import deserialize_messages, record_agent_run, serialize_messages
from shadowbook.agents.deps import ShadowDeps
from shadowbook.config import Settings, normalize_async_database_url
from shadowbook.db.base import Base
from shadowbook.db.models import (
    AgentRun,
    ApiUsageLedger,
    Event,
    Hypothesis,
    HypothesisHistory,
    Twin,
)
from shadowbook.parallel.client import (
    AccountingUnavailableError,
    ParallelClient,
    SpendCapExceededError,
)
from shadowbook.telemetry import _redact_sensitive_attributes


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


def test_normalize_async_database_url_preserves_ssl_modes() -> None:
    """Preserve verify-full / prefer sslmodes and translate sslrootcert to SSLContext."""
    cleaned, args = normalize_async_database_url(
        "postgresql://user:pass@db.example.com/app?sslmode=verify-full&channel_binding=require"
    )
    assert cleaned == "postgresql+asyncpg://user:pass@db.example.com/app"
    assert args["ssl"] == "verify-full"

    cleaned_prefer, args_prefer = normalize_async_database_url(
        "postgresql://user:pass@db.example.com/app?sslmode=prefer"
    )
    assert cleaned_prefer == "postgresql+asyncpg://user:pass@db.example.com/app"
    assert args_prefer["ssl"] == "prefer"

    cleaned_ca, args_ca = normalize_async_database_url(
        "postgresql://user:pass@db.example.com/app?sslmode=verify-full&sslrootcert="
    )
    assert "sslrootcert" not in cleaned_ca
    assert args_ca["ssl"] == "verify-full"

    # Build SSLContext cleanly when sslcert/sslrootcert is supplied with default CA paths
    default_paths = ssl.get_default_verify_paths()
    if default_paths.cafile:
        cleaned_ctx, args_ctx = normalize_async_database_url(
            f"postgresql://user:pass@db.example.com/app?sslmode=verify-full&sslrootcert={default_paths.cafile}"
        )
        assert "sslrootcert" not in cleaned_ctx
        assert isinstance(args_ctx["ssl"], ssl.SSLContext)
        assert args_ctx["ssl"].check_hostname is True
        assert args_ctx["ssl"].verify_mode == ssl.CERT_REQUIRED


def test_telemetry_redacts_unlock_payload() -> None:
    """Ensure /api/auth/unlock payload is stripped before Logfire span export."""
    fake_req = cast(Request, SimpleNamespace(url=SimpleNamespace(path="/api/auth/unlock")))
    attrs = {"values": {"payload": {"access_code": "super-secret"}, "other": 1}, "errors": []}
    redacted = _redact_sensitive_attributes(fake_req, attrs)
    assert "payload" not in redacted["values"]
    assert redacted["values"]["other"] == 1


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

    bad_unicode = await api_client.post("/api/auth/unlock", json={"access_code": "café"})
    assert bad_unicode.status_code == 403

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
async def test_parallel_client_accounting_guards_and_failures(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """ParallelClient requires accounting storage, records transport failures, and enforces cap."""
    # 1. Rejects paid calls when no accounting DB is supplied
    no_db_client = ParallelClient(settings=test_settings)
    try:
        with pytest.raises(AccountingUnavailableError):
            await no_db_client.search(
                objective="No DB test",
                search_queries=["Austin permits"],
            )
    finally:
        await no_db_client.aclose()

    # 2. Successful search logs usage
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
    finally:
        await client.aclose()

    # 3. Extract caps URL list at 20 BEFORE pricing & payload
    respx.post("https://api.parallel.ai/v1/extract").mock(
        return_value=httpx.Response(200, json={"extract_id": "ex_1", "results": [], "errors": []})
    )
    extract_settings = test_settings.model_copy(update={"parallel_daily_spend_cap_usd": 0.11})
    ext_client = ParallelClient(settings=extract_settings, db=db_session)
    try:
        urls_21 = [f"https://example.org/p/{i}" for i in range(21)]
        await ext_client.extract(urls=urls_21, objective="Extract filings", mode="fast")
    finally:
        await ext_client.aclose()

    # 4. Transport failure still records reserved ledger row
    respx.post("https://api.parallel.ai/v1/search").mock(
        side_effect=httpx.ConnectTimeout("timeout")
    )
    fail_client = ParallelClient(settings=test_settings, db=db_session)
    try:
        with pytest.raises(httpx.ConnectTimeout):
            await fail_client.search(objective="Timeout test", search_queries=["timeout"])
    finally:
        await fail_client.aclose()

    count = await db_session.scalar(
        select(func.count(ApiUsageLedger.id)).where(ApiUsageLedger.service == "parallel")
    )
    assert count == 3

    # 5. Monitor type validation
    mon_client = ParallelClient(settings=test_settings, db=db_session)
    try:
        with pytest.raises(ValueError, match="task_run_id"):
            await mon_client.create_monitor(
                webhook_url="https://example.org/hook",
                monitor_type="snapshot",
            )
    finally:
        await mon_client.aclose()

    # 6. Spend cap enforcement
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
