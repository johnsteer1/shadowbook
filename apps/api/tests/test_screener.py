"""Tests for ParallelClient, Pydantic AI tools, Public Red-Team Screener SSE, and seeder."""

from __future__ import annotations

import importlib.util
import json
import os
import sys
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from pydantic import ValidationError
from pydantic_ai import Agent
from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from pydantic_ai.models.test import TestModel
from pydantic_ai.usage import RequestUsage
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shadowbook.agents.base import deserialize_messages
from shadowbook.agents.deps import ShadowDeps
from shadowbook.agents.screener import SCREENER_AGENT_NAME, run_public_screener
from shadowbook.agents.tools import register_parallel_tools
from shadowbook.api.dependencies import get_accounting_session_factory
from shadowbook.api.routes.screener import get_screener_model
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import (
    AgentRun,
    AltDataSnapshot,
    ApiUsageLedger,
    Event,
    Feedback,
    Hypothesis,
    HypothesisHistory,
    Monitor,
    PublicEntity,
    Twin,
)
from shadowbook.db.session import get_db
from shadowbook.main import create_app
from shadowbook.parallel import (
    ParallelClient,
    SpendCapExceededError,
)
from shadowbook.schemas.screener import ScreenerReport, ScreenerRequest


def _screen_payload(**overrides: Any) -> dict[str, Any]:
    """Valid structured ScreenerRequest payload with overridable fields."""
    payload: dict[str, Any] = {
        "deal_prompt": "Acquire the 420k SF infill warehouse at 100 Logistics Way, Round Rock, TX",
        "deal_type": "single_asset_acquisition",
        "strategy": "value_add",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "thesis_angle": "I-35 North supply growth decelerates over the next four quarters",
        "role": "equity_buyer",
        "public_urls": [],
    }
    payload.update(overrides)
    return payload


def _sample_report_dict() -> dict[str, Any]:
    return {
        "deal_name": "North Tech Corridor Logistics Hub",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "submarket": "Round Rock / I-35 North",
        "deal_type": "single_asset_acquisition",
        "strategy": "value_add",
        "role": "equity_buyer",
        "verdict": "caution",
        "conviction_score": 68,
        "thesis_summary": (
            "Public municipal building permits confirm speculative warehouse starts slowed 31% "
            "YoY, but elevated bulk-box deliveries from 2024 warrant conservative lease-up timing."
        ),
        "red_flags": [
            {
                "severity": "medium",
                "title": "Elevated 2024 speculative bulk inventory",
                "detail": "Competing >400k SF boxes along I-35 still offer 4-6 months free rent.",
                "citation_url": "https://example.org/austin-permits",
            }
        ],
        "proposed_hypotheses": [
            {
                "title": "North Austin industrial deliveries stay below 7% of stock",
                "category": "supply",
                "initial_prob": 0.66,
                "breach_threshold": 0.45,
                "direction": "below",
                "rationale": "Municipal permit velocity dropped over the last two quarters.",
            }
        ],
        "suggested_monitors": [
            {
                "name": "Williamson County Industrial Permits",
                "query": "Round Rock Austin industrial warehouse permit site plan",
                "frequency": "1d",
            }
        ],
        "public_citations": [
            {
                "title": "City of Austin Public Permit Log",
                "url": "https://example.org/austin-permits",
                "excerpt": "Industrial permit starts fell 31% year-over-year.",
            }
        ],
    }


def _build_deterministic_screener_model() -> FunctionModel:
    """Two-turn FunctionModel: calls search_public_web, then emits ScreenerReport."""

    def _model_fn(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        # Turn 1: invoke Parallel public web search tool
        if len(messages) == 1:
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name="search_public_web",
                        args={
                            "objective": "Verify North Austin industrial permits and REIT leasing",
                            "search_queries": ["Austin industrial warehouse permits 2025"],
                            "mode": "fast",
                        },
                        tool_call_id="call_search_1",
                    )
                ],
                usage=RequestUsage(input_tokens=420, output_tokens=65),
            )

        # Turn 2: return structured ScreenerReport via output tool
        output_tool = info.output_tools[0].name
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=output_tool,
                    args=_sample_report_dict(),
                    tool_call_id="call_output_1",
                )
            ],
            usage=RequestUsage(input_tokens=880, output_tokens=310),
        )

    return FunctionModel(_model_fn)


def _parse_sse_events(raw_body: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse raw text/event-stream body into (event_name, json_payload) tuples."""
    normalized = raw_body.replace("\r\n", "\n")
    events: list[tuple[str, dict[str, Any]]] = []
    for block in normalized.split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.split("\n"):
            if line.startswith("event:"):
                event_name = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


def _load_seed_showcase_module() -> Any:
    script_path = Path(__file__).resolve().parents[3] / "scripts" / "seed_showcase.py"
    spec = importlib.util.spec_from_file_location("seed_showcase", script_path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["seed_showcase"] = module
    spec.loader.exec_module(module)
    return module


@respx.mock
async def test_parallel_client_extended_endpoints_and_accounting(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify create_task_run, get_task_run_result, create_findall_run, and cancel_monitor."""
    task_create_route = respx.post("https://api.parallel.ai/v1/tasks/runs").mock(
        return_value=httpx.Response(
            200,
            json={
                "run_id": "trun_abc123",
                "status": "queued",
                "processor": "base",
            },
        )
    )
    respx.get("https://api.parallel.ai/v1/tasks/runs/trun_abc123").mock(
        return_value=httpx.Response(
            200,
            json={
                "run_id": "trun_abc123",
                "status": "completed",
                "processor": "base",
                "output": {"summary": "Substation docket delayed 45 days."},
                "basis": [{"url": "https://www.scc.virginia.gov", "title": "Virginia SCC"}],
            },
        )
    )
    findall_route = respx.post("https://api.parallel.ai/v1beta/findall/runs").mock(
        return_value=httpx.Response(
            200,
            json={
                "findall_id": "fa_xyz789",
                "status": "completed",
                "generator": "base",
                "match_limit": 5,
                "matches": [{"name": "Prologis", "url": "https://www.prologis.com"}],
            },
        )
    )
    respx.post("https://api.parallel.ai/v1/monitors/mon_123/cancel").mock(
        return_value=httpx.Response(200, json={"monitor_id": "mon_123", "status": "cancelled"})
    )
    respx.post("https://api.parallel.ai/v1/monitors/mon_204/cancel").mock(
        return_value=httpx.Response(204)
    )

    client = ParallelClient(settings=test_settings, db=db_session)
    try:
        # 1. create_task_run with output_schema
        created = await client.create_task_run(
            "Verify Dominion substation schedule in Loudoun County",
            processor="base",
            output_schema={"type": "object", "properties": {"summary": {"type": "string"}}},
        )
        assert created.run_id == "trun_abc123"
        assert created.status == "queued"
        assert created.processor == "base"
        sent_body = json.loads(task_create_route.calls.last.request.content)
        assert sent_body["task_spec"]["output_schema"]["type"] == "object"

        # 2. get_task_run_result
        fetched = await client.get_task_run_result("trun_abc123")
        assert fetched.status == "completed"
        assert fetched.output == {"summary": "Substation docket delayed 45 days."}
        assert len(fetched.basis) == 1

        # 3. create_findall_run
        findall = await client.create_findall_run(
            "Public industrial REITs with Austin TX portfolios",
            match_limit=5,
            generator="base",
        )
        assert findall.findall_id == "fa_xyz789"
        assert len(findall.matches) == 1
        sent_fa = json.loads(findall_route.calls.last.request.content)
        assert sent_fa["match_limit"] == 5

        # 4. cancel_monitor (JSON + 204 empty body)
        cancelled_json = await client.cancel_monitor("mon_123")
        assert cancelled_json.monitor_id == "mon_123"
        assert cancelled_json.status == "cancelled"

        cancelled_empty = await client.cancel_monitor("mon_204")
        assert cancelled_empty.monitor_id == "mon_204"
        assert cancelled_empty.status == "cancelled"

        # 5. Path traversal and parameter validation
        with pytest.raises(ValueError, match="monitor_id"):
            await client.cancel_monitor("../bad/id")
        with pytest.raises(ValueError, match="run_id"):
            await client.get_task_run_result("bad/run")
        with pytest.raises(ValueError, match="match_limit"):
            await client.create_findall_run("Valid objective", match_limit=0)
    finally:
        await client.aclose()

    # All 5 calls logged to api_usage_ledger
    ledger_count = await db_session.scalar(
        select(func.count(ApiUsageLedger.id)).where(ApiUsageLedger.service == "parallel")
    )
    assert ledger_count == 5

    # Spend cap blocks create_task_run and create_findall_run
    tight_settings = test_settings.model_copy(update={"parallel_daily_spend_cap_usd": 0.01})
    capped = ParallelClient(settings=tight_settings, db=db_session)
    try:
        with pytest.raises(SpendCapExceededError):
            await capped.create_task_run("Over budget task", processor="base")
        with pytest.raises(SpendCapExceededError):
            await capped.create_findall_run("Over budget findall", generator="base")
    finally:
        await capped.aclose()


@respx.mock
async def test_parallel_tools_graceful_spend_cap_and_extract(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify Parallel tools emit citations and surface SpendCapExceededError cleanly."""
    respx.post("https://api.parallel.ai/v1/extract").mock(
        return_value=httpx.Response(
            200,
            json={
                "extract_id": "ext_1",
                "results": [
                    {
                        "url": "https://example.org/sec-10k",
                        "title": "SEC Form 10-K",
                        "excerpts": ["Portfolio occupancy reached 96.3%."],
                    }
                ],
                "errors": [],
            },
        )
    )
    respx.post("https://api.parallel.ai/v1/tasks/runs").mock(
        return_value=httpx.Response(
            200,
            json={"run_id": "trun_tool_1", "status": "queued", "processor": "lite"},
        )
    )

    captured_citations: list[dict[str, Any]] = []

    async def _collect_citation(citation: dict[str, Any]) -> None:
        captured_citations.append(citation)

    def _tool_exercise_model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        # 60s screener must NOT expose the expensive launch_deep_research_task tool
        tool_names = {tool.name for tool in info.function_tools}
        assert tool_names == {"search_public_web", "extract_public_urls"}
        if len(messages) == 1:
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name="extract_public_urls",
                        args={
                            "urls": ["https://example.org/sec-10k", "file:///etc/passwd"],
                            "objective": "Extract occupancy from 10-K",
                        },
                        tool_call_id="c1",
                    ),
                ]
            )
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=info.output_tools[0].name,
                    args=_sample_report_dict(),
                    tool_call_id="c3",
                )
            ]
        )

    parallel = ParallelClient(settings=test_settings, db=db_session)
    try:
        deps = ShadowDeps(
            db=db_session,
            parallel=parallel,
            settings=test_settings,
            on_citation=_collect_citation,
        )
        req = ScreenerRequest(
            **_screen_payload(
                deal_prompt="Scottsdale Power Center retail acquisition from a public REIT",
                deal_type="single_asset_acquisition",
                strategy="core_plus",
                asset_class="Retail",
                market="Phoenix, AZ",
                thesis_angle="Phoenix retail rents re-rate as grocer tenant demand firms up",
                public_urls=["https://example.org/sec-10k"],
            )
        )
        report, run = await run_public_screener(
            req,
            deps,
            model=FunctionModel(_tool_exercise_model),
        )
        assert isinstance(report, ScreenerReport)
        assert run.status == "completed"
        assert len(captured_citations) == 1
        assert captured_citations[0]["url"] == "https://example.org/sec-10k"

        # Explicitly opt in to launch_deep_research_task on a separate deep-research agent
        def _deep_task_model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
            tool_names = {tool.name for tool in info.function_tools}
            assert "launch_deep_research_task" in tool_names
            if len(messages) == 1:
                return ModelResponse(
                    parts=[
                        ToolCallPart(
                            tool_name="launch_deep_research_task",
                            args={
                                "input_prompt": "Deep check SEC occupancy trends",
                                "processor": "lite",
                            },
                            tool_call_id="c2",
                        )
                    ]
                )
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name=info.output_tools[0].name,
                        args=_sample_report_dict(),
                        tool_call_id="c4",
                    )
                ]
            )

        deep_agent: Agent[ShadowDeps, ScreenerReport] = register_parallel_tools(
            Agent(
                FunctionModel(_deep_task_model),
                deps_type=ShadowDeps,
                output_type=ScreenerReport,
            ),
            include_deep_research=True,
        )
        deep_res = await deep_agent.run("Run deep research", deps=deps)
        assert isinstance(deep_res.output, ScreenerReport)
    finally:
        await parallel.aclose()

    # Now verify SpendCapExceededError is returned gracefully as tool output (not crashing run)
    tight_settings = test_settings.model_copy(update={"parallel_daily_spend_cap_usd": 0.0001})
    capped_parallel = ParallelClient(settings=tight_settings, db=db_session)
    tool_return_seen: list[str] = []

    def _capped_model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        if len(messages) == 1:
            return ModelResponse(
                parts=[
                    ToolCallPart(
                        tool_name="search_public_web",
                        args={"objective": "Search permits", "search_queries": ["Austin permits"]},
                        tool_call_id="cap_1",
                    )
                ]
            )
        tool_return_seen.append(str(messages[-1]))
        return ModelResponse(
            parts=[
                ToolCallPart(
                    tool_name=info.output_tools[0].name,
                    args=_sample_report_dict(),
                    tool_call_id="cap_out",
                )
            ]
        )

    try:
        deps = ShadowDeps(db=db_session, parallel=capped_parallel, settings=tight_settings)
        report, _ = await run_public_screener(
            ScreenerRequest(**_screen_payload(market="Austin, TX")),
            deps,
            model=FunctionModel(_capped_model),
        )
        assert report.verdict == "caution"
        assert tool_return_seen and "spend_cap_exceeded" in tool_return_seen[0]
    finally:
        await capped_parallel.aclose()


async def test_screener_agent_with_test_model(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify ScreenerAgent works deterministically with Pydantic AI TestModel."""
    parallel = ParallelClient(settings=test_settings, db=db_session)
    try:
        deps = ShadowDeps(db=db_session, parallel=parallel, settings=test_settings)
        # call_tools=[] avoids hitting unmocked Parallel HTTP while testing TestModel output schema
        report, run = await run_public_screener(
            ScreenerRequest(**_screen_payload()),
            deps,
            model=TestModel(call_tools=[]),
        )
        assert isinstance(report, ScreenerReport)
        assert run.agent_name == SCREENER_AGENT_NAME
        assert len(deserialize_messages(run.messages_json)) >= 2
    finally:
        await parallel.aclose()


@respx.mock
async def test_screen_sse_endpoint_auth_stream_persistence_and_recent(
    db_session: AsyncSession,
    db_session_factory: async_sessionmaker[AsyncSession],
    test_settings: Settings,
) -> None:
    """Verify POST /api/screen auth (401), unlocked SSE (200), persistence, and /recent."""
    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "search_sse_1",
                "results": [
                    {
                        "url": "https://example.org/austin-permits",
                        "title": "City of Austin Public Permit Log",
                        "excerpts": ["Industrial permit starts fell 31% year-over-year."],
                    }
                ],
            },
        )
    )

    app = create_app(enable_telemetry=False)
    use_postgres = os.environ.get("SHADOWBOOK_INTEGRATION_DB") == "1"

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_screener_model] = _build_deterministic_screener_model
    app.dependency_overrides[get_accounting_session_factory] = lambda: (
        db_session_factory if use_postgres else None
    )

    payload = _screen_payload(
        deal_prompt="North Tech Corridor 420k SF industrial facility in Round Rock, TX",
        thesis_angle="Test supply deceleration along I-35 North over the next four quarters",
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        # 1. Locked request must fail with 401
        locked = await client.post("/api/screen", json=payload)
        assert locked.status_code == 401

        # 2. Unlock via access cookie
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200

        # 3. Stream SSE screening run
        res = await client.post("/api/screen", json=payload)
        assert res.status_code == 200
        assert "text/event-stream" in res.headers.get("content-type", "")

        events = _parse_sse_events(res.text)
        event_names = [name for name, _ in events]
        assert "phase" in event_names
        assert "citation" in event_names
        assert "report" in event_names
        assert "done" in event_names

        phases = [data["phase"] for name, data in events if name == "phase"]
        assert phases == ["initializing", "searching", "synthesizing"]

        citations = [data for name, data in events if name == "citation"]
        assert any(c["url"] == "https://example.org/austin-permits" for c in citations)

        report_event = next(data for name, data in events if name == "report")
        parsed_report = ScreenerReport.model_validate(report_event["report"])
        assert parsed_report.deal_name == "North Tech Corridor Logistics Hub"
        assert parsed_report.verdict == "caution"
        assert parsed_report.conviction_score == 68
        assert parsed_report.deal_type == "single_asset_acquisition"
        assert parsed_report.strategy == "value_add"
        assert parsed_report.role == "equity_buyer"

        done_event = next(data for name, data in events if name == "done")
        assert done_event["status"] == "completed"
        assert done_event["input_tokens"] == 1300
        assert done_event["output_tokens"] == 375

        # 4. Verify agent_runs + api_usage_ledger persistence
        saved_runs = list(
            (
                await db_session.execute(
                    select(AgentRun).where(AgentRun.agent_name == SCREENER_AGENT_NAME)
                )
            )
            .scalars()
            .all()
        )
        assert len(saved_runs) == 1
        assert saved_runs[0].status == "completed"
        assert saved_runs[0].input_tokens == 1300
        assert saved_runs[0].output_tokens == 375
        assert len(saved_runs[0].messages_json) >= 3

        # 5. Logout and verify GET /api/screen/recent remains open (read-only)
        logout = await client.post("/api/auth/logout")
        assert logout.status_code == 200

        recent = await client.get("/api/screen/recent")
        assert recent.status_code == 200
        recent_body = recent.json()
        assert recent_body["total"] == 1
        assert recent_body["items"][0]["report"]["deal_name"] == "North Tech Corridor Logistics Hub"


async def test_screen_sse_emits_error_event_on_agent_failure(
    db_session: AsyncSession,
    db_session_factory: async_sessionmaker[AsyncSession],
    test_settings: Settings,
) -> None:
    """Verify POST /api/screen emits a structured error SSE event and logs failed AgentRun."""

    def _failing_model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        raise RuntimeError("Simulated upstream LLM outage")

    app = create_app(enable_telemetry=False)
    use_postgres = os.environ.get("SHADOWBOOK_INTEGRATION_DB") == "1"

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_screener_model] = lambda: FunctionModel(_failing_model)
    app.dependency_overrides[get_accounting_session_factory] = lambda: (
        db_session_factory if use_postgres else None
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200

        res = await client.post(
            "/api/screen",
            json=_screen_payload(
                deal_prompt="Simulated failure check for a warehouse in Austin, TX",
                thesis_angle="Simulated upstream outage path for a structured deal screen",
            ),
        )
        assert res.status_code == 200
        events = _parse_sse_events(res.text)
        error_events = [data for name, data in events if name == "error"]
        assert len(error_events) == 1
        assert error_events[0]["code"] == "screener_failed"

        failed_runs = list(
            (
                await db_session.execute(
                    select(AgentRun).where(
                        AgentRun.agent_name == SCREENER_AGENT_NAME,
                        AgentRun.status == "failed",
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(failed_runs) == 1
        assert "RuntimeError" in (failed_runs[0].error_message or "")


async def test_screen_sse_emits_timeout_error_event(
    db_session: AsyncSession,
    db_session_factory: async_sessionmaker[AsyncSession],
    test_settings: Settings,
) -> None:
    """Verify POST /api/screen emits a dedicated screener_timeout SSE error on TimeoutError."""

    def _timing_out_model(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        raise TimeoutError("Simulated synthesis timeout")

    app = create_app(enable_telemetry=False)
    use_postgres = os.environ.get("SHADOWBOOK_INTEGRATION_DB") == "1"

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_screener_model] = lambda: FunctionModel(_timing_out_model)
    app.dependency_overrides[get_accounting_session_factory] = lambda: (
        db_session_factory if use_postgres else None
    )

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        unlock = await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
        assert unlock.status_code == 200

        res = await client.post(
            "/api/screen",
            json=_screen_payload(
                asset_class="Multifamily",
                market="Charlotte, NC",
                deal_type="development_land",
                strategy="opportunistic",
                deal_prompt="Simulated timeout check for a Charlotte multifamily development site",
                thesis_angle="Simulated synthesis timeout path for a structured deal screen",
            ),
        )
        assert res.status_code == 200
        events = _parse_sse_events(res.text)
        error_events = [data for name, data in events if name == "error"]
        assert len(error_events) == 1
        assert error_events[0]["code"] == "screener_timeout"
        assert "timed out" in error_events[0]["message"].lower()


async def test_seed_showcase_idempotency(
    db_session: AsyncSession,
    api_client: httpx.AsyncClient,
) -> None:
    """Seeding creates only the 6 verified public entities and is idempotent on re-run."""
    seeder = _load_seed_showcase_module()

    async def _table_counts() -> dict[str, int]:
        models: dict[str, Any] = {
            "twins": Twin,
            "hypotheses": Hypothesis,
            "hypothesis_history": HypothesisHistory,
            "monitors": Monitor,
            "events": Event,
            "public_entities": PublicEntity,
            "alt_data_snapshots": AltDataSnapshot,
            "agent_runs": AgentRun,
            "api_usage_ledger": ApiUsageLedger,
            "feedback": Feedback,
        }
        counts: dict[str, int] = {}
        for name, model in models.items():
            counts[name] = int((await db_session.scalar(select(func.count(model.id)))) or 0)
        return counts

    first = await seeder.seed_showcase_data(db_session)
    counts_after_first = await _table_counts()

    assert first.public_entities_created == 6
    assert counts_after_first["public_entities"] == 6
    assert counts_after_first["twins"] == 0
    assert counts_after_first["hypotheses"] == 0
    assert counts_after_first["hypothesis_history"] == 0
    assert counts_after_first["monitors"] == 0
    assert counts_after_first["events"] == 0
    assert counts_after_first["alt_data_snapshots"] == 0
    assert counts_after_first["agent_runs"] == 0
    assert counts_after_first["api_usage_ledger"] == 0
    assert counts_after_first["feedback"] == 0

    # Only the 6 verified public REIT entities are seeded.
    tickers = set(
        (await db_session.execute(select(PublicEntity.ticker).distinct())).scalars().all()
    )
    assert tickers == {"PLD", "EQIX", "VMRK", "MAA", "BXP", "SPG"}

    # Second run must create zero new rows and preserve exact counts
    second = await seeder.seed_showcase_data(db_session)
    counts_after_second = await _table_counts()

    assert second.public_entities_created == 0
    assert counts_after_second == counts_after_first

    # Verify read-only API endpoints reflect the seeded public-data state cleanly
    twins_res = await api_client.get("/api/twins", params={"showcase_only": "true"})
    assert twins_res.status_code == 200
    assert twins_res.json()["total"] == 0

    recent_res = await api_client.get("/api/screen/recent")
    assert recent_res.status_code == 200
    assert recent_res.json()["total"] == 0


# ---------------------------------------------------------------------------
# Structured deal screener validation & backward compatibility
# ---------------------------------------------------------------------------


def test_screener_request_accepts_valid_structured_deal() -> None:
    """A fully specified structured deal validates and normalizes whitespace."""
    request = ScreenerRequest(
        deal_prompt="  Acquire the 420k SF infill warehouse at 100 Logistics Way, Round Rock TX  ",
        deal_type="distressed_debt_cmbs",
        strategy="credit_debt",
        asset_class="  Industrial  ",
        market="  Austin, TX  ",
        thesis_angle="  CMBS special servicing volume in Austin rises over the next 12 months  ",
        role="lender_note_buyer",
        scale_and_basis="  $48M / $185 per SF  ",
        counterparty="   ",
        public_urls=["https://example.org/cmbs/remittance-2025"],
    )
    assert request.asset_class == "Industrial"
    assert request.market == "Austin, TX"
    assert request.thesis_angle.startswith("CMBS special servicing")
    assert request.role == "lender_note_buyer"
    assert request.scale_and_basis == "$48M / $185 per SF"
    assert request.counterparty is None
    assert request.public_urls == ["https://example.org/cmbs/remittance-2025"]

    # role and optional fields are defaulted for minimal valid payloads
    minimal = ScreenerRequest(**_screen_payload())
    assert minimal.role == "equity_buyer"
    assert minimal.scale_and_basis is None
    assert minimal.counterparty is None


@pytest.mark.parametrize(
    "bad_prompt",
    [
        "Austin industrial",
        "Prologis",
        "Prologis ticker PLD",
        "Dallas multifamily supply",
        "short",
        "   Austin industrial    ",
    ],
)
def test_screener_request_rejects_bare_market_sector_or_ticker(bad_prompt: str) -> None:
    """Bare market/sector/ticker queries (<4 words or <15 chars) are rejected."""
    with pytest.raises(ValidationError):
        ScreenerRequest(**_screen_payload(deal_prompt=bad_prompt))


@pytest.mark.parametrize(
    ("field", "bad_value"),
    [
        ("deal_type", "office_flip"),
        ("strategy", "yolo"),
        ("role", "landlord"),
        ("asset_class", "X"),
        ("asset_class", "  x  "),
        ("market", " "),
        ("market", "  x  "),
        ("thesis_angle", "Too short thesis"),
        ("thesis_angle", "   short thesis" + " " * 20),
        ("scale_and_basis", "x" * 301),
    ],
)
def test_screener_request_rejects_invalid_field_values(field: str, bad_value: str) -> None:
    """Invalid enum values, too-short fields, and oversized optionals are rejected."""
    with pytest.raises(ValidationError):
        ScreenerRequest(**_screen_payload(**{field: bad_value}))


@pytest.mark.parametrize(
    "missing_field",
    ["deal_prompt", "deal_type", "strategy", "asset_class", "market", "thesis_angle"],
)
def test_screener_request_requires_structured_deal_fields(missing_field: str) -> None:
    """Every structured deal field is required; omitting any one fails validation."""
    payload = _screen_payload()
    payload.pop(missing_field)
    with pytest.raises(ValidationError):
        ScreenerRequest(**payload)


def test_legacy_archived_screener_report_deserializes_without_ontology() -> None:
    """Archived agent_runs.output_json rows without deal_type/strategy/role still validate."""
    legacy_report = {
        "deal_name": "Legacy Archived Deal",
        "asset_class": "Industrial",
        "market": "Austin, TX",
        "verdict": "proceed",
        "conviction_score": 71,
        "thesis_summary": "Archived report created before the structured deal ontology existed.",
        "red_flags": [],
        "proposed_hypotheses": [],
        "suggested_monitors": [],
        "public_citations": [],
    }
    parsed = ScreenerReport.model_validate(legacy_report)
    assert parsed.deal_type is None
    assert parsed.strategy is None
    assert parsed.role is None
    assert parsed.deal_name == "Legacy Archived Deal"
