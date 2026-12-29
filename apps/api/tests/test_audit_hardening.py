"""Regression tests for PR #6 adversarial audit hardening (Findings 1-11)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import importlib.util
import itertools
import json
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock

import httpx
import pytest
import respx
from fastapi import HTTPException
from pydantic import ValidationError
from pydantic_ai import Agent
from pydantic_ai.exceptions import UsageLimitExceeded
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from starlette.requests import Request

from shadowbook.agents.deps import ShadowDeps
from shadowbook.agents.screener import (
    SCREENER_USAGE_LIMITS,
    build_screener_agent,
    run_public_screener,
)
from shadowbook.agents.tools import register_parallel_tools
from shadowbook.agents.triage import TRIAGE_USAGE_LIMITS, triage_monitor_event
from shadowbook.api.dependencies import (
    get_accounting_session_factory,
    get_parallel_client,
    get_triage_model_override,
)
from shadowbook.api.routes.webhooks_parallel import _verify_webhook_signature
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import Base
from shadowbook.db.models import (
    AgentRun,
    ApiUsageLedger,
    Event,
    Hypothesis,
    HypothesisHistory,
    Monitor,
    Twin,
)
from shadowbook.db.session import get_db
from shadowbook.main import create_app
from shadowbook.parallel.client import ParallelClient, _sanitize_path_segment
from shadowbook.schemas.screener import (
    PublicCitation,
    RedFlagItem,
    ScreenerReport,
    ScreenerRequest,
)
from shadowbook.schemas.triage import ParallelWebhookPayload, TriageCitation
from shadowbook.schemas.twins import PromoteTwinRequest


def _valid_screener_kwargs() -> dict[str, Any]:
    return {
        "deal_prompt": "Acquire the 420k SF infill warehouse at 100 Logistics Way, Round Rock, TX",
        "deal_type": "single_asset_acquisition",
        "strategy": "value_add",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "thesis_angle": "I-35 North supply growth decelerates over the next four quarters",
    }


def _sign_body(body_bytes: bytes, secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()


async def _make_file_sqlite_factory(
    tmp_path: Path,
    filename: str = "hardening.db",
) -> tuple[Any, async_sessionmaker[AsyncSession]]:
    db_file = tmp_path / filename
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_file}")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


# ---------------------------------------------------------------------------
# Finding 1: Durable millisecond-scoped accounting + CancelledError handling
# ---------------------------------------------------------------------------


@respx.mock
async def test_parallel_durable_accounting_survives_request_rollback(
    tmp_path: Path,
    test_settings: Settings,
) -> None:
    """Billed ApiUsageLedger rows committed via accounting_session_factory survive rollback."""
    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={"search_id": "srch_durable_1", "results": []},
        )
    )
    engine, factory = await _make_file_sqlite_factory(tmp_path, "durable_accounting.db")
    try:
        async with factory() as request_session:
            client = ParallelClient(
                db=request_session,
                accounting_session_factory=factory,
                settings=test_settings,
            )
            try:
                res = await client.search(
                    objective="Durable spend check",
                    search_queries=["Austin permits"],
                )
                assert res.search_id == "srch_durable_1"
            finally:
                await client.aclose()

            # Simulate downstream failure / SSE disconnect rolling back the request session
            await request_session.rollback()

        # Verify ledger row survived in a brand-new session
        async with factory() as verify_session:
            rows = list(
                (
                    await verify_session.execute(
                        select(ApiUsageLedger).where(ApiUsageLedger.service == "parallel")
                    )
                )
                .scalars()
                .all()
            )
            assert len(rows) == 1
            assert rows[0].status_code == 200
            assert rows[0].metadata_json.get("state") == "completed"
    finally:
        await engine.dispose()


async def test_parallel_cancelled_error_finalizes_ledger_and_reraises(
    tmp_path: Path,
    test_settings: Settings,
) -> None:
    """In-flight CancelledError reconciles reservation as cancelled (status_code=0) & reraises."""
    started = asyncio.Event()

    async def _slow_handler(_request: httpx.Request) -> httpx.Response:
        started.set()
        await asyncio.sleep(30)
        return httpx.Response(200, json={"search_id": "never", "results": []})

    engine, factory = await _make_file_sqlite_factory(tmp_path, "cancelled_accounting.db")
    try:
        transport = httpx.MockTransport(_slow_handler)
        async with httpx.AsyncClient(
            base_url=test_settings.parallel_base_url,
            transport=transport,
        ) as http_client:
            client = ParallelClient(
                accounting_session_factory=factory,
                settings=test_settings,
                http_client=http_client,
            )
            task = asyncio.create_task(
                client.search(objective="Cancel test", search_queries=["cancel"])
            )
            await started.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

        async with factory() as verify_session:
            rows = list(
                (
                    await verify_session.execute(
                        select(ApiUsageLedger).where(ApiUsageLedger.service == "parallel")
                    )
                )
                .scalars()
                .all()
            )
            assert len(rows) == 1
            assert rows[0].status_code == 0
            assert rows[0].metadata_json.get("state") == "cancelled"
            assert "CancelledError" in str(rows[0].metadata_json.get("error", ""))
    finally:
        await engine.dispose()


async def test_get_parallel_client_wires_accounting_session_factory(
    db_session: AsyncSession,
    db_session_factory: async_sessionmaker[AsyncSession],
    test_settings: Settings,
) -> None:
    """Verify get_parallel_client passes accounting_session_factory into ParallelClient."""
    assert get_accounting_session_factory() is not None
    gen = get_parallel_client(
        db=db_session,
        accounting_session_factory=db_session_factory,
        settings=test_settings,
    )
    client = await anext(gen)
    try:
        assert client._accounting_session_factory is db_session_factory
    finally:
        with pytest.raises(StopAsyncIteration):
            await anext(gen)


# ---------------------------------------------------------------------------
# Finding 2: Commit failed triage audit trail before returning 502
# ---------------------------------------------------------------------------


@respx.mock
async def test_failed_triage_commits_audit_trail_for_webhook_and_deep_research(
    tmp_path: Path,
    test_settings: Settings,
) -> None:
    """Both webhook and deep-research commit failed Event + AgentRun before returning 502."""
    engine, factory = await _make_file_sqlite_factory(tmp_path, "failed_triage.db")
    try:
        async with factory() as seed_session:
            twin = Twin(
                slug="miami-coastal-office",
                name="Brickell Bay Tower",
                asset_class="Office",
                market="Miami, FL",
                thesis_summary="Public coastal office thesis.",
            )
            seed_session.add(twin)
            await seed_session.commit()

        def _failing_triage(_msgs: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
            raise RuntimeError("Simulated LLM outage during triage")

        app = create_app(enable_telemetry=False)

        async def _override_db() -> AsyncIterator[AsyncSession]:
            async with factory() as session:
                yield session

        app.dependency_overrides[get_db] = _override_db
        app.dependency_overrides[get_settings] = lambda: test_settings
        app.dependency_overrides[get_accounting_session_factory] = lambda: factory
        app.dependency_overrides[get_triage_model_override] = lambda: FunctionModel(_failing_triage)

        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            # 1. Webhook triage failure -> HTTP 502 + committed audit trail
            raw_body = json.dumps(
                {
                    "external_id": "evt_fail_webhook_001",
                    "twin_slug": "miami-coastal-office",
                    "title": "Insurance Rate Hike Notice",
                    "summary": "Public insurer filing raises commercial windstorm rates.",
                }
            ).encode("utf-8")
            sig = _sign_body(raw_body, test_settings.webhook_secret)
            wh_res = await client.post(
                "/api/webhooks/parallel",
                content=raw_body,
                headers={"content-type": "application/json", "X-Shadowbook-Signature": sig},
            )
            assert wh_res.status_code == 502
            assert wh_res.json()["detail"] == "Triage evaluation failed."

            # 2. Deep-research triage failure -> HTTP 502 + committed audit trail
            respx.post("https://api.parallel.ai/v1/search").mock(
                return_value=httpx.Response(
                    200,
                    json={
                        "search_id": "srch_fail_dr_1",
                        "results": [
                            {
                                "url": "https://example.org/miami-permits",
                                "title": "Miami Building Dept",
                                "excerpts": ["New office tower permit filed."],
                            }
                        ],
                    },
                )
            )
            unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
            assert unlock.status_code == 200
            dr_res = await client.post("/api/twins/miami-coastal-office/deep-research", json={})
            assert dr_res.status_code == 502
            assert dr_res.json()["detail"] == "Triage evaluation failed."

        # Verify BOTH failed events and failed agent runs were durably committed
        async with factory() as verify_session:
            events = list((await verify_session.execute(select(Event))).scalars().all())
            assert len(events) == 2
            assert {e.source for e in events} == {"parallel_monitor", "deep_research"}
            assert all(e.triage_status == "failed" for e in events)

            runs = list(
                (
                    await verify_session.execute(
                        select(AgentRun).where(AgentRun.agent_name == "triage")
                    )
                )
                .scalars()
                .all()
            )
            assert len(runs) == 2
            assert all(r.status == "failed" for r in runs)
            assert all("RuntimeError" in (r.error_message or "") for r in runs)
    finally:
        await engine.dispose()


# ---------------------------------------------------------------------------
# Finding 3: Fail-closed webhook auth & deterministic body-hash replay protection
# ---------------------------------------------------------------------------


def test_webhook_auth_fails_closed_unless_dev_opt_in() -> None:
    """Webhook auth returns 503 when secret is blank/whitespace unless explicitly allowed in dev."""
    raw_body = b'{"title":"test"}'
    fake_req = Request({"type": "http", "headers": []})

    # Blank secret in dev with default allow_unsigned_webhooks_in_dev=False -> 503
    dev_closed = Settings(environment="development", webhook_secret="   ")
    assert dev_closed.allow_unsigned_webhooks_in_dev is False
    with pytest.raises(HTTPException) as exc_info:
        _verify_webhook_signature(fake_req, raw_body, dev_closed)
    assert exc_info.value.status_code == 503

    # Blank secret in production even if allow_unsigned_webhooks_in_dev=True -> 503
    prod_opt_in = Settings(
        environment="production",
        webhook_secret="",
        allow_unsigned_webhooks_in_dev=True,
    )
    with pytest.raises(HTTPException) as exc_prod:
        _verify_webhook_signature(fake_req, raw_body, prod_opt_in)
    assert exc_prod.value.status_code == 503

    # Blank secret in dev with explicit allow_unsigned_webhooks_in_dev=True -> allowed
    dev_open = Settings(
        environment="development",
        webhook_secret="",
        allow_unsigned_webhooks_in_dev=True,
    )
    _verify_webhook_signature(fake_req, raw_body, dev_open)

    # Whitespace-padded secret signs against stripped secret
    padded_secret = Settings(environment="development", webhook_secret="  top-secret  ")
    valid_sig = _sign_body(raw_body, "top-secret")
    signed_req = Request(
        {
            "type": "http",
            "headers": [(b"x-shadowbook-signature", valid_sig.encode("ascii"))],
        }
    )
    _verify_webhook_signature(signed_req, raw_body, padded_secret)


async def test_webhook_replay_without_external_id_deduplicates_via_body_sha256(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Identical webhook payloads lacking external_id deduplicate via body-sha256 fallback."""
    twin = Twin(
        slug="denver-infill-industrial",
        name="Denver I-70 Logistics",
        asset_class="Industrial",
        market="Denver, CO",
        thesis_summary="Public Denver industrial permit tracking.",
    )
    db_session.add(twin)
    await db_session.commit()

    def _ok_triage(_msgs: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=info.output_tools[0].name,
                    args={
                        "severity": "info",
                        "summary": "Routine update.",
                        "material_impact": False,
                        "hypothesis_updates": [],
                        "recommended_action": "Monitor.",
                    },
                )
            ]
        )

    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None
    app.dependency_overrides[get_triage_model_override] = lambda: FunctionModel(_ok_triage)

    raw_body = json.dumps(
        {
            "twin_slug": "denver-infill-industrial",
            "title": "Unsigned-ID Replay Signal",
            "summary": "No external_id field supplied by sender.",
        }
    ).encode("utf-8")
    expected_ext_id = f"body-sha256:{hashlib.sha256(raw_body).hexdigest()}"
    sig = _sign_body(raw_body, test_settings.webhook_secret)
    headers = {"content-type": "application/json", "X-Shadowbook-Signature": sig}

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        first = await client.post("/api/webhooks/parallel", content=raw_body, headers=headers)
        assert first.status_code == 200
        assert first.json()["status"] == "processed"
        assert first.json()["deduplicated"] is False

        replay = await client.post("/api/webhooks/parallel", content=raw_body, headers=headers)
        assert replay.status_code == 200
        assert replay.json()["status"] == "duplicate"
        assert replay.json()["deduplicated"] is True
        assert replay.json()["event_id"] == first.json()["event_id"]

    saved_events = list(
        (await db_session.execute(select(Event).where(Event.external_id == expected_ext_id)))
        .scalars()
        .all()
    )
    assert len(saved_events) == 1


# ---------------------------------------------------------------------------
# Finding 4: Bound Screener & Triage agents against spend amplification
# ---------------------------------------------------------------------------


@respx.mock
async def test_screener_and_triage_tool_and_usage_limits(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify tool restriction, UsageLimits, and timeout enforcement on screener & triage."""
    assert SCREENER_USAGE_LIMITS.request_limit == 8
    assert SCREENER_USAGE_LIMITS.tool_calls_limit == 10
    assert TRIAGE_USAGE_LIMITS.request_limit == 4
    assert TRIAGE_USAGE_LIMITS.tool_calls_limit == 0

    # 1. Screener agent registers ONLY search_public_web & extract_public_urls
    observed_tools: set[str] = set()

    def _inspect_tools(_msgs: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        observed_tools.update(t.name for t in info.function_tools)
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=info.output_tools[0].name,
                    args={
                        "deal_name": "Tool Bound Check",
                        "asset_class": "Industrial",
                        "market": "Austin, TX",
                        "verdict": "caution",
                        "conviction_score": 50,
                        "thesis_summary": "Bounded tool check for 60s screener agent.",
                    },
                )
            ]
        )

    screener_agent = build_screener_agent(FunctionModel(_inspect_tools))
    parallel = ParallelClient(db=db_session, settings=test_settings)
    try:
        deps = ShadowDeps(db=db_session, parallel=parallel, settings=test_settings)
        await screener_agent.run("Check tools", deps=deps)
        assert observed_tools == {"search_public_web", "extract_public_urls"}

        # Separate opt-in includes launch_deep_research_task
        deep_tools: set[str] = set()

        def _inspect_deep(_msgs: list[ModelMessage], info: AgentInfo) -> ModelResponse:
            deep_tools.update(t.name for t in info.function_tools)
            return ModelResponse(parts=[TextPart(content="ok")])

        deep_agent: Agent[ShadowDeps, str] = register_parallel_tools(
            Agent(FunctionModel(_inspect_deep), deps_type=ShadowDeps, output_type=str),
            include_deep_research=True,
        )
        await deep_agent.run("Check deep tools", deps=deps)
        assert deep_tools == {
            "search_public_web",
            "extract_public_urls",
            "launch_deep_research_task",
        }

        # 2. Screener timeout enforcement
        async def _slow_model(_msgs: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
            await asyncio.sleep(5.0)
            return ModelResponse(parts=[TextPart(content="late")])

        with pytest.raises(TimeoutError):
            await run_public_screener(
                ScreenerRequest(
                    **{
                        **_valid_screener_kwargs(),
                        "deal_prompt": "Timeout test property in Austin TX industrial park",
                    }
                ),
                deps,
                model=FunctionModel(_slow_model),
                timeout_seconds=0.05,
            )

        # 3. Screener tool_calls_limit=10 enforcement (runaway tool amplification blocked)
        respx.post("https://api.parallel.ai/v1/search").mock(
            return_value=httpx.Response(200, json={"search_id": "s_loop", "results": []})
        )
        turn = 0

        def _tool_amplification_model(
            _msgs: list[ModelMessage],
            _info: AgentInfo,
        ) -> ModelResponse:
            nonlocal turn
            turn += 1
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name="search_public_web",
                        args={
                            "objective": "Runaway search",
                            "search_queries": [f"query {turn}-{i}"],
                        },
                        tool_call_id=f"loop_{turn}_{i}",
                    )
                    for i in range(4)
                ]
            )

        with pytest.raises(UsageLimitExceeded):
            await run_public_screener(
                ScreenerRequest(
                    **{
                        **_valid_screener_kwargs(),
                        "deal_prompt": "Runaway loop property in Austin TX industrial park",
                    }
                ),
                deps,
                model=FunctionModel(_tool_amplification_model),
            )

        # 4. Triage agent registers zero function tools and passes TRIAGE_USAGE_LIMITS
        triage_tools_seen: list[str] = []

        def _triage_model(_msgs: list[ModelMessage], info: AgentInfo) -> ModelResponse:
            triage_tools_seen.extend(t.name for t in info.function_tools)
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name=info.output_tools[0].name,
                        args={
                            "severity": "info",
                            "summary": "No material impact.",
                            "material_impact": False,
                            "hypothesis_updates": [],
                            "recommended_action": "Continue monitoring.",
                        },
                    )
                ]
            )

        twin = Twin(
            slug="triage-limit-twin",
            name="Limit Test Twin",
            asset_class="Industrial",
            market="Dallas, TX",
            thesis_summary="Test triage usage limits.",
        )
        db_session.add(twin)
        await db_session.flush()
        event = Event(
            twin_id=twin.id,
            source="parallel_monitor",
            severity="info",
            title="Limit Test Event",
            summary="Test summary.",
        )
        db_session.add(event)
        await db_session.flush()

        triage_res = await triage_monitor_event(
            db=db_session,
            parallel=parallel,
            settings=test_settings,
            event=event,
            model_override=FunctionModel(_triage_model),
        )
        assert triage_tools_seen == []
        assert triage_res.agent_run.status == "completed"
    finally:
        await parallel.aclose()


# ---------------------------------------------------------------------------
# Finding 5: Deduplicate hypothesis_id & reload freshly locked rows
# ---------------------------------------------------------------------------


async def test_triage_deduplicates_updates_and_reloads_concurrent_changes(
    tmp_path: Path,
    test_settings: Settings,
) -> None:
    """Duplicate hypothesis_ids don't double-count, and concurrent DB updates aren't lost."""
    engine, factory = await _make_file_sqlite_factory(tmp_path, "triage_concurrency.db")
    try:
        async with factory() as seed_session:
            twin = Twin(
                slug="seattle-industrial-port",
                name="Duwamish Port Logistics",
                asset_class="Industrial",
                market="Seattle, WA",
                thesis_summary="Port industrial infill thesis.",
            )
            seed_session.add(twin)
            await seed_session.flush()
            hyp = Hypothesis(
                twin_id=twin.id,
                title="Port vacancy stays under 6%",
                category="supply",
                current_prob=0.60,
                breach_threshold=0.40,
                direction="below",
                status="monitoring",
            )
            event = Event(
                twin_id=twin.id,
                source="parallel_monitor",
                severity="watch",
                title="Competing Port Permit",
                summary="New warehouse permit filed.",
            )
            seed_session.add_all([hyp, event])
            await seed_session.commit()
            hyp_id = hyp.id
            event_id = event.id

        # Simulate a concurrent writer updating current_prob from 0.60 -> 0.50 while LLM runs,
        # AND the LLM emitting duplicate updates for the same hypothesis_id (0.45 then 0.35).
        async def _concurrent_and_dup_model(
            _msgs: list[ModelMessage],
            info: AgentInfo,
        ) -> ModelResponse:
            async with factory() as other_session:
                other_hyp = await other_session.get(Hypothesis, hyp_id)
                assert other_hyp is not None
                other_hyp.current_prob = 0.50
                await other_session.commit()

            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name=info.output_tools[0].name,
                        args={
                            "severity": "alert",
                            "summary": "Supply surge detected.",
                            "material_impact": True,
                            "hypothesis_updates": [
                                {
                                    "hypothesis_id": str(hyp_id),
                                    "new_prob": 0.45,
                                    "rationale": "First draft estimate.",
                                    "citations": [],
                                },
                                {
                                    "hypothesis_id": str(hyp_id),
                                    "new_prob": 0.35,
                                    "rationale": "Final revised estimate after permit review.",
                                    "citations": [],
                                },
                            ],
                            "recommended_action": "Review lease-up assumptions.",
                        },
                    )
                ]
            )

        async with factory() as session:
            loaded_event = await session.get(Event, event_id)
            assert loaded_event is not None
            parallel = ParallelClient(
                db=session,
                accounting_session_factory=factory,
                settings=test_settings,
            )
            try:
                result = await triage_monitor_event(
                    db=session,
                    parallel=parallel,
                    settings=test_settings,
                    event=loaded_event,
                    model_override=FunctionModel(_concurrent_and_dup_model),
                )
                await session.commit()
            finally:
                await parallel.aclose()

            assert result.updated_hypothesis_ids == [hyp_id]
            assert result.breached_hypothesis_ids == [hyp_id]

        async with factory() as verify_session:
            refreshed_hyp = await verify_session.get(Hypothesis, hyp_id)
            assert refreshed_hyp is not None
            assert refreshed_hyp.current_prob == 0.35
            assert refreshed_hyp.status == "breached"
            assert refreshed_hyp.evidence_summary == "Final revised estimate after permit review."

            history = list(
                (
                    await verify_session.execute(
                        select(HypothesisHistory).where(HypothesisHistory.hypothesis_id == hyp_id)
                    )
                )
                .scalars()
                .all()
            )
            # Exactly ONE history row (deduped) computed against concurrent 0.50 (not stale 0.60!)
            assert len(history) == 1
            assert history[0].previous_prob == 0.50
            assert history[0].new_prob == 0.35
            assert history[0].delta == -0.15
    finally:
        await engine.dispose()


# ---------------------------------------------------------------------------
# Finding 6: Compensate orphaned Parallel monitor on DB commit failure
# ---------------------------------------------------------------------------


@respx.mock
async def test_promote_twin_cancels_orphaned_monitor_on_commit_failure(
    db_session: AsyncSession,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """When db.commit() fails after creating a Parallel monitor, cancel_monitor is called."""
    respx.post("https://api.parallel.ai/v1/monitors").mock(
        return_value=httpx.Response(
            200,
            json={"monitor_id": "par_mon_orphan_77", "status": "active"},
        )
    )
    cancel_route = respx.post("https://api.parallel.ai/v1/monitors/par_mon_orphan_77/cancel").mock(
        return_value=httpx.Response(
            200,
            json={"monitor_id": "par_mon_orphan_77", "status": "cancelled"},
        )
    )

    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None

    payload = {
        "name": "Orphan Monitor Test Park",
        "asset_class": "Industrial",
        "market": "Houston, TX",
        "thesis_summary": "Test compensation rollback when commit fails.",
        "register_parallel_monitor": True,
    }

    async def _failing_commit() -> None:
        raise IntegrityError("INSERT INTO monitors", {}, Exception("unique violation"))

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200

        monkeypatch.setattr(db_session, "commit", _failing_commit)
        res = await client.post("/api/twins/promote", json=payload)
        assert res.status_code == 409

    assert cancel_route.called
    assert cancel_route.call_count == 1

    # Twin and Monitor must have been rolled back
    twin_count = await db_session.scalar(select(func.count(Twin.id)))
    monitor_count = await db_session.scalar(select(func.count(Monitor.id)))
    assert twin_count == 0
    assert monitor_count == 0


@respx.mock
async def test_promote_twin_commit_failure_survives_cancel_monitor_error(
    db_session: AsyncSession,
    test_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cleanup errors from cancel_monitor are caught and do not mask the commit error."""
    respx.post("https://api.parallel.ai/v1/monitors").mock(
        return_value=httpx.Response(
            200,
            json={"monitor_id": "par_mon_orphan_88", "status": "active"},
        )
    )
    cancel_route = respx.post("https://api.parallel.ai/v1/monitors/par_mon_orphan_88/cancel").mock(
        return_value=httpx.Response(500, json={"error": "upstream down"})
    )

    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None

    async def _failing_commit() -> None:
        raise RuntimeError("Simulated DB connection drop")

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200

        monkeypatch.setattr(db_session, "commit", _failing_commit)
        res = await client.post(
            "/api/twins/promote",
            json={
                "name": "Orphan Cleanup Failure Park",
                "asset_class": "Industrial",
                "market": "Houston, TX",
                "thesis_summary": "Verify cleanup errors never mask commit failure.",
                "register_parallel_monitor": True,
            },
        )
        assert res.status_code == 500
        assert res.json()["detail"] == "Failed to persist promoted Deal Digital Twin."

    assert cancel_route.called


# ---------------------------------------------------------------------------
# Deal ontology: multi-hypothesis + multi-monitor promotion
# ---------------------------------------------------------------------------


def _promote_app(db_session: AsyncSession, test_settings: Settings) -> Any:
    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None
    return app


@respx.mock
async def test_promote_twin_persists_all_hypotheses_monitors_and_ontology(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Multi-hypothesis + multi-monitor promotion persists everything plus ontology metadata."""
    ids = itertools.count(1)
    register_route = respx.post("https://api.parallel.ai/v1/monitors").mock(
        side_effect=lambda _request: httpx.Response(
            200,
            json={"monitor_id": f"par_mon_multi_{next(ids)}", "status": "active"},
        )
    )
    app = _promote_app(db_session, test_settings)

    payload: dict[str, Any] = {
        "name": "Round Rock Infill Logistics Note",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "thesis_summary": "Public CMBS filings point to an opportunistic note purchase.",
        "deal_type": "distressed_debt_cmbs",
        "strategy": "credit_debt",
        "role": "lender_note_buyer",
        "scale_and_basis": "$48M / $185 per SF",
        "counterparty": "Prologis",
        "hypotheses": [
            {
                "title": "Austin industrial CMBS special servicing volume exceeds 4% of balance",
                "category": "debt",
                "initial_prob": 0.62,
                "breach_threshold": 0.55,
                "direction": "above",
            },
            {
                "title": "Note trades at more than 15% discount to unpaid principal balance",
                "category": "valuation",
                "initial_prob": 0.58,
                "breach_threshold": 0.40,
                "direction": "below",
            },
            {
                "title": "Submarket vacancy stays below 8% through the next four quarters",
                "category": "supply",
                "initial_prob": 0.64,
                "breach_threshold": 0.45,
                "direction": "below",
            },
        ],
        "monitors": [
            {
                "name": "Austin CMBS Special Servicing Notices",
                "query": "Austin industrial CMBS special servicing notice remittance report",
                "frequency": "1d",
            },
            {
                "name": "Travis County Trustee Foreclosures",
                "query": "Travis County trustee foreclosure notice industrial warehouse",
                "frequency": "6h",
            },
        ],
        "register_parallel_monitor": True,
    }

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200
        res = await client.post("/api/twins/promote", json=payload)
        assert res.status_code == 201
        detail = res.json()

    assert len(detail["hypotheses"]) == 3
    assert {h["title"] for h in detail["hypotheses"]} == {h["title"] for h in payload["hypotheses"]}
    assert all(len(h["history"]) == 1 for h in detail["hypotheses"])

    assert len(detail["monitors"]) == 2
    monitors_by_name = {m["name"]: m for m in detail["monitors"]}
    assert set(monitors_by_name) == {
        "Austin CMBS Special Servicing Notices",
        "Travis County Trustee Foreclosures",
    }
    assert monitors_by_name["Austin CMBS Special Servicing Notices"]["frequency"] == "1d"
    assert monitors_by_name["Travis County Trustee Foreclosures"]["frequency"] == "6h"
    assert all(m["status"] == "active" for m in detail["monitors"])
    assert len({m["parallel_monitor_id"] for m in detail["monitors"]}) == 2
    assert register_route.call_count == 2

    assert detail["metadata_json"] == {
        "promoted_via": "api",
        "deal_type": "distressed_debt_cmbs",
        "strategy": "credit_debt",
        "role": "lender_note_buyer",
        "scale_and_basis": "$48M / $185 per SF",
        "counterparty": "Prologis",
    }

    assert await db_session.scalar(select(func.count(Twin.id))) == 1
    assert await db_session.scalar(select(func.count(Hypothesis.id))) == 3
    assert await db_session.scalar(select(func.count(Monitor.id))) == 2


async def test_promote_twin_legacy_single_monitor_query_stays_backward_compatible(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Legacy monitor_name/monitor_query promotion still creates one monitor and no ontology."""
    app = _promote_app(db_session, test_settings)
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200
        res = await client.post(
            "/api/twins/promote",
            json={
                "name": "Legacy Single Monitor Park",
                "asset_class": "Industrial",
                "market": "Houston, TX",
                "thesis_summary": "Legacy payload without structured deal ontology fields.",
                "monitor_name": "Houston Permit Watch",
                "monitor_query": "Houston industrial warehouse permit filings",
                "monitor_frequency": "1w",
                "register_parallel_monitor": False,
            },
        )
        assert res.status_code == 201
        detail = res.json()

    assert len(detail["monitors"]) == 1
    monitor = detail["monitors"][0]
    assert monitor["name"] == "Houston Permit Watch"
    assert monitor["query"] == "Houston industrial warehouse permit filings"
    assert monitor["frequency"] == "1w"
    assert monitor["status"] == "unregistered"
    assert detail["metadata_json"] == {"promoted_via": "api"}


@respx.mock
async def test_promote_twin_multi_monitor_registration_failure_cancels_created_monitors(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """If a later monitor registration fails, all previously created monitors are cancelled."""
    calls = itertools.count(1)

    def _register(request: httpx.Request) -> httpx.Response:
        index = next(calls)
        if index == 1:
            return httpx.Response(200, json={"monitor_id": "par_mon_first_ok", "status": "active"})
        return httpx.Response(500, json={"error": "upstream down"})

    respx.post("https://api.parallel.ai/v1/monitors").mock(side_effect=_register)
    cancel_route = respx.post("https://api.parallel.ai/v1/monitors/par_mon_first_ok/cancel").mock(
        return_value=httpx.Response(
            200, json={"monitor_id": "par_mon_first_ok", "status": "cancelled"}
        )
    )
    app = _promote_app(db_session, test_settings)

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200
        res = await client.post(
            "/api/twins/promote",
            json={
                "name": "Partial Registration Park",
                "asset_class": "Industrial",
                "market": "Houston, TX",
                "thesis_summary": "Verify multi-monitor registration failure compensation.",
                "monitors": [
                    {"name": "First Monitor", "query": "Houston industrial permit filings"},
                    {"name": "Second Monitor", "query": "Houston industrial zoning dockets"},
                ],
                "register_parallel_monitor": True,
            },
        )
        assert res.status_code == 502

    assert cancel_route.call_count == 1
    assert await db_session.scalar(select(func.count(Twin.id))) == 0
    assert await db_session.scalar(select(func.count(Monitor.id))) == 0


# ---------------------------------------------------------------------------
# Finding 9: Reject "." in _sanitize_path_segment
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_segment", ["", "   ", ".", " . ", "..", "../foo", "a/b", "a\\b"])
def test_sanitize_path_segment_rejects_dot_and_traversal(bad_segment: str) -> None:
    """Reject '.', '..', empty strings, and path separators cleanly."""
    with pytest.raises(ValueError, match="monitor_id"):
        _sanitize_path_segment(bad_segment, "monitor_id")


def test_sanitize_path_segment_allows_valid_ids() -> None:
    assert _sanitize_path_segment("mon_abc-123", "monitor_id") == "mon_abc-123"


# ---------------------------------------------------------------------------
# Finding 10: Strict http(s) URL validation & webhook citation cap
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_url",
    [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "ftp://example.org/file.pdf",
        "https://",
        "http://",
        "https://exam ple.org/host-space",
        "https://example.org/has\nnewline",
        "https://example.org/" + ("a" * 2040),
    ],
)
def test_strict_http_url_validation_across_schemas(bad_url: str) -> None:
    """Reject non-http(s), empty-netloc, whitespace, and >2048-char URLs across schemas."""
    with pytest.raises(ValidationError):
        ScreenerRequest(**_valid_screener_kwargs(), public_urls=[bad_url])
    with pytest.raises(ValidationError):
        PublicCitation(title="Bad Source", url=bad_url)
    with pytest.raises(ValidationError):
        RedFlagItem(severity="high", title="Bad Flag", detail="Detail text", citation_url=bad_url)
    with pytest.raises(ValidationError):
        TriageCitation(title="Bad Triage", url=bad_url)
    with pytest.raises(ValidationError):
        PromoteTwinRequest(
            name="Valid Deal",
            asset_class="Industrial",
            market="Austin, TX",
            thesis_summary="Valid public thesis summary.",
            public_source_urls=[bad_url],
        )


def test_webhook_resolved_citations_validates_and_caps_at_25() -> None:
    """ParallelWebhookPayload.resolved_citations filters invalid URLs and caps at 25."""
    citations: list[dict[str, Any]] = [
        {"url": "javascript:alert(1)", "title": "XSS"},
        {"url": "https://", "title": "Empty Host"},
        {"url": "https://example.org/" + ("x" * 2050), "title": "Too Long"},
    ] + [{"url": f"https://example.org/filing/{i}", "title": f"Filing {i}"} for i in range(40)]

    payload = ParallelWebhookPayload(citations=citations)
    resolved = payload.resolved_citations()
    assert len(resolved) == 25
    assert all(c["url"].startswith("https://example.org/filing/") for c in resolved)


def test_screener_report_accepts_valid_http_urls() -> None:
    report = ScreenerReport(
        deal_name="Valid Deal",
        asset_class="Industrial",
        market="Austin, TX",
        verdict="proceed",
        conviction_score=75,
        thesis_summary="Valid public thesis grounded in municipal filings.",
        red_flags=[
            RedFlagItem(
                severity="low",
                title="Minor permit delay",
                detail="Expected 30-day review.",
                citation_url="https://www.austintexas.gov/permits",
            )
        ],
        public_citations=[
            PublicCitation(
                title="Austin Permits",
                url="https://www.austintexas.gov/permits",
                excerpt="Permit filed.",
            )
        ],
    )
    assert report.public_citations[0].url == "https://www.austintexas.gov/permits"


# ---------------------------------------------------------------------------
# Finding 11: Advisory lock in scripts/seed_showcase.py on Postgres
# ---------------------------------------------------------------------------


async def test_seed_showcase_acquires_advisory_lock_on_postgres(
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """seed_showcase_data acquires pg_advisory_xact_lock when bind dialect is postgresql."""
    script_path = Path(__file__).resolve().parents[3] / "scripts" / "seed_showcase.py"
    spec = importlib.util.spec_from_file_location("seed_showcase_lock_test", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["seed_showcase_lock_test"] = module
    spec.loader.exec_module(module)

    executed_sql: list[str] = []
    real_execute = db_session.execute

    fake_pg_bind = SimpleNamespace(dialect=SimpleNamespace(name="postgresql"))

    async def _intercept_execute(stmt: Any, params: Any = None, *args: Any, **kwargs: Any) -> Any:
        sql_str = str(stmt)
        if "pg_advisory_xact_lock" in sql_str:
            executed_sql.append(sql_str)
            return AsyncMock()
        return await real_execute(stmt, params, *args, **kwargs)

    monkeypatch.setattr(db_session, "get_bind", lambda: fake_pg_bind)
    monkeypatch.setattr(db_session, "execute", _intercept_execute)

    summary = await module.seed_showcase_data(db_session)
    assert summary.public_entities_created == 6
    assert len(executed_sql) == 1
    assert "pg_advisory_xact_lock" in executed_sql[0]
