"""Tests for webhook triage agent, Parallel webhook receiver, and twin mutation routes."""

from __future__ import annotations

import hashlib
import hmac
import json
import time
import uuid
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
import respx
from fastapi import HTTPException
from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from starlette.requests import Request

from shadowbook.agents.base import deserialize_messages
from shadowbook.api.dependencies import (
    get_accounting_session_factory,
    get_triage_model_override,
)
from shadowbook.api.routes.twins import _clean_search_excerpt
from shadowbook.api.routes.webhooks_parallel import _verify_webhook_signature
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import utcnow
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


def _make_triage_function_model(decision_payload: dict[str, Any]) -> FunctionModel:
    """Create a deterministic FunctionModel returning a structured TriageDecision tool call."""

    def _responder(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        assert info.output_tools, "Expected structured output tool for TriageDecision"
        tool_name = info.output_tools[0].name
        return ModelResponse(
            parts=[ToolCallPart(tool_name=tool_name, args=decision_payload)],
        )

    return FunctionModel(_responder, model_name="function:test-triage")


def _sign_body(body_bytes: bytes, secret: str) -> str:
    return hmac.new(secret.encode("utf-8"), body_bytes, hashlib.sha256).hexdigest()


async def _build_test_client(
    db_session: AsyncSession,
    test_settings: Settings,
    *,
    triage_model: FunctionModel | None = None,
    accounting_session_factory: async_sessionmaker[AsyncSession] | None = None,
) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(enable_telemetry=False)

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    def _override_settings() -> Settings:
        return test_settings

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = _override_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: accounting_session_factory
    if triage_model is not None:
        app.dependency_overrides[get_triage_model_override] = lambda: triage_model

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


async def _unlock_client(client: httpx.AsyncClient, code: str = "test-secret-code") -> None:
    res = await client.post("/api/auth/unlock", json={"access_code": code})
    assert res.status_code == 200
    assert res.json()["unlocked"] is True


async def test_parallel_webhook_hmac_dedup_breach_and_agent_trace(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify HMAC auth, idempotent dedup, breach flip (below + above), history, and AgentRun."""
    twin = Twin(
        slug="phoenix-logistics-hub",
        name="Phoenix West Logistics Hub",
        asset_class="Industrial",
        market="Phoenix, AZ",
        submarket="West Valley",
        thesis_summary="Track competing speculative warehouse deliveries and cap-rate drift.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp_below = Hypothesis(
        twin_id=twin.id,
        title="West Valley industrial vacancy stays below 9%",
        category="supply",
        current_prob=0.62,
        breach_threshold=0.40,
        direction="below",
        status="monitoring",
    )
    hyp_above = Hypothesis(
        twin_id=twin.id,
        title="Probability of municipal impact fee hike exceeds 70%",
        category="regulatory",
        current_prob=0.35,
        breach_threshold=0.70,
        direction="above",
        status="monitoring",
    )
    monitor = Monitor(
        twin_id=twin.id,
        parallel_monitor_id="mon_phoenix_001",
        name="Phoenix West Permits Monitor",
        query="Phoenix West Valley industrial warehouse permits zoning",
        frequency="1d",
        status="active",
    )
    db_session.add_all([hyp_below, hyp_above, monitor])
    await db_session.commit()

    decision_payload = {
        "severity": "critical",
        "summary": (
            "City of Goodyear approved 2.1M SF speculative logistics park plus impact fee hike."
        ),
        "material_impact": True,
        "hypothesis_updates": [
            {
                "hypothesis_id": str(hyp_below.id),
                "new_prob": 0.28,
                "rationale": "2.1M SF new spec supply materially raises submarket vacancy risk.",
                "citations": [
                    {
                        "title": "Goodyear Planning Commission Minutes",
                        "url": "https://example.org/goodyear/permit-2025-114",
                        "excerpt": "Approved 2.1M SF speculative distribution center.",
                    }
                ],
            },
            {
                "hypothesis_id": str(hyp_above.id),
                "new_prob": 0.78,
                "rationale": "City council advanced impact fee ordinance to final reading.",
                "citations": [
                    {
                        "title": "Goodyear City Council Agenda",
                        "url": "https://example.org/goodyear/council-fee-ordinance",
                        "excerpt": "Proposed 18% industrial impact fee adjustment.",
                    }
                ],
            },
        ],
        "recommended_action": "Re-underwrite exit cap rate +25 bps and review lease-up buffer.",
    }
    triage_model = _make_triage_function_model(decision_payload)

    async for client in _build_test_client(db_session, test_settings, triage_model=triage_model):
        webhook_body = {
            "external_id": "evt_parallel_phoenix_001",
            "parallel_monitor_id": "mon_phoenix_001",
            "title": "Goodyear Approves 2.1M SF Speculative Logistics Park",
            "summary": "Public planning commission approval for competing industrial supply.",
            "citations": [
                {
                    "title": "Goodyear Planning Commission Minutes",
                    "url": "https://example.org/goodyear/permit-2025-114",
                    "excerpt": "Approved 2.1M SF speculative distribution center.",
                }
            ],
        }
        raw_bytes = json.dumps(webhook_body).encode("utf-8")

        # 1. Missing signature -> 401
        missing_res = await client.post(
            "/api/webhooks/parallel",
            content=raw_bytes,
            headers={"content-type": "application/json"},
        )
        assert missing_res.status_code == 401

        # 2. Invalid signature -> 401 (plus direct UTF-8 safety check on compare_digest)
        bad_res = await client.post(
            "/api/webhooks/parallel",
            content=raw_bytes,
            headers={
                "content-type": "application/json",
                "X-Shadowbook-Signature": "deadbeef",
            },
        )
        assert bad_res.status_code == 401

        fake_unicode_req = cast(
            Request,
            SimpleNamespace(headers={"x-parallel-signature": "sha256=café-bad"}),
        )
        with pytest.raises(HTTPException) as exc_info:
            _verify_webhook_signature(fake_unicode_req, raw_bytes, test_settings)
        assert exc_info.value.status_code == 401

        # 3. Valid signature via X-Parallel-Signature with sha256= prefix -> 200 processed
        sig = _sign_body(raw_bytes, test_settings.webhook_secret)
        ok_res = await client.post(
            "/api/webhooks/parallel",
            content=raw_bytes,
            headers={
                "content-type": "application/json",
                "X-Parallel-Signature": f"sha256={sig}",
            },
        )
        assert ok_res.status_code == 200
        body = ok_res.json()
        assert body["status"] == "processed"
        assert body["deduplicated"] is False
        assert body["twin_slug"] == twin.slug
        assert body["severity"] == "critical"
        assert body["triage_status"] == "triaged"
        assert body["updated_hypotheses"] == 2
        assert body["breached_hypotheses"] == 2
        assert body["agent_run_id"] is not None

        # Verify DB mutations
        await db_session.refresh(hyp_below)
        await db_session.refresh(hyp_above)
        await db_session.refresh(monitor)
        assert hyp_below.current_prob == 0.28
        assert hyp_below.status == "breached"
        assert hyp_above.current_prob == 0.78
        assert hyp_above.status == "breached"
        assert monitor.last_triggered_at is not None

        event_id = uuid.UUID(body["event_id"])
        saved_event = await db_session.get(Event, event_id)
        assert saved_event is not None
        assert saved_event.triage_status == "triaged"
        assert saved_event.severity == "critical"
        assert saved_event.monitor_id == monitor.id

        history_rows = list(
            (
                await db_session.execute(
                    select(HypothesisHistory).where(HypothesisHistory.event_id == event_id)
                )
            )
            .scalars()
            .all()
        )
        assert len(history_rows) == 2
        deltas = {row.hypothesis_id: row.delta for row in history_rows}
        assert deltas[hyp_below.id] == round(0.28 - 0.62, 4)
        assert deltas[hyp_above.id] == round(0.78 - 0.35, 4)

        agent_run = await db_session.get(AgentRun, uuid.UUID(body["agent_run_id"]))
        assert agent_run is not None
        assert agent_run.agent_name == "triage"
        assert agent_run.status == "completed"
        assert len(agent_run.messages_json) >= 2
        rehydrated = deserialize_messages(agent_run.messages_json)
        assert len(rehydrated) == len(agent_run.messages_json)

        # 4. Duplicate external_id -> idempotent 200, no extra rows created
        dup_res = await client.post(
            "/api/webhooks/parallel",
            content=raw_bytes,
            headers={
                "content-type": "application/json",
                "X-Shadowbook-Signature": sig,
            },
        )
        assert dup_res.status_code == 200
        dup_body = dup_res.json()
        assert dup_body["status"] == "duplicate"
        assert dup_body["deduplicated"] is True
        assert dup_body["event_id"] == body["event_id"]

        event_count = await db_session.scalar(
            select(func.count(Event.id)).where(Event.external_id == "evt_parallel_phoenix_001")
        )
        assert event_count == 1

        run_count = await db_session.scalar(
            select(func.count(AgentRun.id)).where(AgentRun.event_id == event_id)
        )
        assert run_count == 1


async def test_parallel_webhook_twin_slug_fallback_and_recovery_to_monitoring(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify twin_slug fallback matching and recovery to monitoring above threshold."""
    twin = Twin(
        slug="nashville-gulch-multifamily",
        name="Gulch Commons Residences",
        asset_class="Multifamily",
        market="Nashville, TN",
        thesis_summary="Urban infill multifamily absorption thesis.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="Downtown absorption keeps effective rent growth positive",
        category="demand",
        current_prob=0.30,
        breach_threshold=0.35,
        direction="below",
        status="breached",
    )
    db_session.add(hyp)
    await db_session.commit()

    decision_payload = {
        "severity": "info",
        "summary": "Major healthcare employer announced downtown headquarters expansion.",
        "material_impact": True,
        "hypothesis_updates": [
            {
                "hypothesis_id": str(hyp.id),
                "new_prob": 0.58,
                "rationale": "New downtown employment catalyst supports absorption recovery.",
                "citations": [],
            }
        ],
        "recommended_action": "Continue monitoring quarterly leasing velocity.",
    }
    triage_model = _make_triage_function_model(decision_payload)

    async for client in _build_test_client(db_session, test_settings, triage_model=triage_model):
        raw_bytes = json.dumps(
            {
                "external_id": "evt_nashville_fallback_001",
                "twin_slug": twin.slug,
                "title": "Employer HQ Expansion Announced",
                "summary": "1,400 new corporate jobs announced in downtown Nashville.",
            }
        ).encode("utf-8")
        sig = _sign_body(raw_bytes, test_settings.webhook_secret)

        res = await client.post(
            "/api/webhooks/parallel",
            content=raw_bytes,
            headers={"content-type": "application/json", "X-Shadowbook-Signature": sig},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["twin_slug"] == twin.slug
        assert data["breached_hypotheses"] == 0
        assert data["updated_hypotheses"] == 1

        await db_session.refresh(hyp)
        assert hyp.current_prob == 0.58
        assert hyp.status == "monitoring"


@respx.mock
async def test_promote_twin_auth_gate_persistence_and_parallel_monitor(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify POST /api/twins/promote enforces cookie gate and persists twin/hypotheses/monitor."""
    respx.post("https://api.parallel.ai/v1/monitors").mock(
        return_value=httpx.Response(
            200,
            json={"monitor_id": "par_mon_9911", "status": "active"},
        )
    )

    payload = {
        "name": "Raleigh Research Triangle Labs",
        "asset_class": "Life Sciences",
        "market": "Raleigh-Durham, NC",
        "submarket": "RTP Core",
        "thesis_summary": "Public NIH grant velocity supports lab leasing in RTP.",
        "public_address": "100 Research Parkway, Durham, NC",
        "public_source_urls": ["https://example.org/rtp/planning-2025"],
        "hypotheses": [
            {
                "title": "RTP Class A lab vacancy remains under 14%",
                "description": "Tracked via public brokerage quarterly market reports.",
                "category": "demand",
                "initial_prob": 0.68,
                "breach_threshold": 0.40,
                "direction": "below",
            },
            {
                "title": "Competing speculative lab starts stay muted",
                "category": "supply",
                "initial_prob": 0.72,
                "breach_threshold": 0.45,
                "direction": "below",
            },
        ],
        "monitor_query": "Raleigh Durham RTP life sciences lab permits NIH grants",
        "monitor_frequency": "1d",
        "register_parallel_monitor": True,
    }

    async for client in _build_test_client(db_session, test_settings):
        # 1. Locked -> 401
        locked = await client.post("/api/twins/promote", json=payload)
        assert locked.status_code == 401

        # 2. Unlock cookie -> 201 created
        await _unlock_client(client)
        created = await client.post("/api/twins/promote", json=payload)
        assert created.status_code == 201
        detail = created.json()
        assert detail["slug"] == "raleigh-research-triangle-labs"
        assert detail["asset_class"] == "Life Sciences"
        assert len(detail["hypotheses"]) == 2
        for hyp in detail["hypotheses"]:
            assert len(hyp["history"]) == 1
            assert hyp["history"][0]["delta"] == 0.0
            assert hyp["status"] == "monitoring"

        assert len(detail["monitors"]) == 1
        assert detail["monitors"][0]["parallel_monitor_id"] == "par_mon_9911"
        assert detail["monitors"][0]["status"] == "active"

        # Verify Parallel monitor API usage ledger row recorded
        ledger_count = await db_session.scalar(
            select(func.count(ApiUsageLedger.id)).where(
                ApiUsageLedger.service == "parallel",
                ApiUsageLedger.endpoint == "/v1/monitors",
            )
        )
        assert ledger_count == 1

        # 3. Duplicate explicit slug -> 409
        dup_slug_payload = {**payload, "slug": detail["slug"], "register_parallel_monitor": False}
        conflict = await client.post("/api/twins/promote", json=dup_slug_payload)
        assert conflict.status_code == 409


@respx.mock
async def test_deep_research_auth_gate_parallel_search_and_triage(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify POST /api/twins/{slug}/deep-research gates paid access, searches, and triages."""
    twin = Twin(
        slug="dallas-infill-cold-storage",
        name="DFW Airport Cold Storage",
        asset_class="Industrial",
        market="Dallas-Fort Worth, TX",
        submarket="DFW North",
        thesis_summary="Temperature-controlled logistics asset tracked via public permits.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="DFW cold storage supply growth stays constrained",
        category="supply",
        current_prob=0.66,
        breach_threshold=0.45,
        direction="below",
        status="monitoring",
    )
    db_session.add(hyp)
    await db_session.commit()

    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "srch_dfw_001",
                "results": [
                    {
                        "url": "https://example.org/dfw/cold-storage-permit",
                        "title": "Irving Planning Approves 320k SF Cold Storage Facility",
                        "publish_date": "2025-02-18",
                        "excerpts": [
                            "Irving city council approved a 320,000 SF automated cold storage hub."
                        ],
                    }
                ],
            },
        )
    )

    decision_payload = {
        "severity": "alert",
        "summary": "New 320k SF cold storage permit approved within 4 miles of subject asset.",
        "material_impact": True,
        "hypothesis_updates": [
            {
                "hypothesis_id": str(hyp.id),
                "new_prob": 0.42,
                "rationale": "Direct cold-storage competitor permit breaches supply constraint.",
                "citations": [
                    {
                        "title": "Irving Planning Approves 320k SF Cold Storage Facility",
                        "url": "https://example.org/dfw/cold-storage-permit",
                        "excerpt": "320,000 SF automated cold storage hub approved.",
                    }
                ],
            }
        ],
        "recommended_action": "Review tenant renewal schedule and freezer power-capacity comps.",
    }
    triage_model = _make_triage_function_model(decision_payload)

    async for client in _build_test_client(db_session, test_settings, triage_model=triage_model):
        # 1. Locked -> 401
        locked = await client.post(
            f"/api/twins/{twin.slug}/deep-research",
            json={"focus_prompt": "cold storage permits near DFW"},
        )
        assert locked.status_code == 401

        # 2. Unlock cookie -> 200 deep research completed
        await _unlock_client(client)
        ok = await client.post(
            f"/api/twins/{twin.slug}/deep-research",
            json={"focus_prompt": "cold storage permits near DFW", "search_mode": "fast"},
        )
        assert ok.status_code == 200
        body = ok.json()
        assert body["twin_slug"] == twin.slug
        assert body["search_result_count"] == 1
        assert body["updated_hypotheses"] == 1
        assert body["breached_hypotheses"] == 1
        assert body["event"]["source"] == "deep_research"
        assert body["event"]["severity"] == "alert"
        assert body["event"]["triage_status"] == "triaged"
        assert body["twin"]["hypotheses"][0]["current_prob"] == 0.42
        assert body["twin"]["hypotheses"][0]["status"] == "breached"
        assert len(body["twin"]["hypotheses"][0]["history"]) == 1

        # Verify both Parallel and OpenRouter ledger rows persisted
        parallel_rows = await db_session.scalar(
            select(func.count(ApiUsageLedger.id)).where(
                ApiUsageLedger.service == "parallel",
                ApiUsageLedger.twin_id == twin.id,
            )
        )
        openrouter_rows = await db_session.scalar(
            select(func.count(ApiUsageLedger.id)).where(
                ApiUsageLedger.service == "openrouter",
                ApiUsageLedger.twin_id == twin.id,
            )
        )
        assert parallel_rows == 1
        assert openrouter_rows == 1

        # 3. Unknown slug -> 404
        missing = await client.post("/api/twins/does-not-exist/deep-research", json={})
        assert missing.status_code == 404


def _parse_sse_events(raw_body: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse a raw text/event-stream body into (event_name, json_payload) tuples."""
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


def test_clean_search_excerpt_strips_pdf_markdown_artifacts() -> None:
    """Verify markdown/PDF scrape noise is removed before an excerpt is cited."""
    raw = (
        "## 2025 Q2 Industrial Market Report\n\n"
        "**Vacancy** rose to 8\\.4% across [West Valley](https://example.org/report.pdf) "
        "__submarkets__ \\.\n"
        "\\- Deliveries: 2\\+M SF\n"
        "\\* Rent growth fell to 1\\.2%"
    )

    cleaned = _clean_search_excerpt(raw)

    assert "#" not in cleaned
    assert "**" not in cleaned
    assert "__" not in cleaned
    assert "\\" not in cleaned
    assert "https://example.org/report.pdf" not in cleaned
    assert "West Valley" in cleaned
    assert "8.4%" in cleaned
    assert "2+M SF" in cleaned
    assert "1.2%" in cleaned
    assert "\n" not in cleaned
    assert "  " not in cleaned


def test_clean_search_excerpt_truncates_and_keeps_plain_text() -> None:
    """Verify plain excerpts pass through and long excerpts are capped with an ellipsis."""
    assert _clean_search_excerpt("Plain permit filing excerpt.") == "Plain permit filing excerpt."

    capped = _clean_search_excerpt("word " * 400, max_len=120)
    assert len(capped) == 120
    assert capped.endswith("…")


def test_clean_search_excerpt_is_linear_time_on_unmatched_brackets() -> None:
    """Verify hostile unmatched-bracket input cannot trigger catastrophic regex backtracking."""
    hostile = "[" * 10_000 + " hello"

    started = time.perf_counter()
    cleaned = _clean_search_excerpt(hostile)
    elapsed = time.perf_counter() - started

    assert elapsed < 0.25, f"_clean_search_excerpt took {elapsed:.3f}s on hostile input"
    assert cleaned.endswith("…")
    assert len(cleaned) <= 600


@respx.mock
async def test_deep_research_overwrites_summary_and_exposes_triage_metadata(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify triage overwrites event.summary and surfaces recommended_action + deltas."""
    twin = Twin(
        slug="atlanta-westside-lab",
        name="Atlanta Westside Lab",
        asset_class="Life Sciences",
        market="Atlanta, GA",
        submarket="West Midtown",
        thesis_summary="Lab conversion pipeline tracked through public permits.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="West Midtown lab vacancy stays below 15%",
        category="supply",
        current_prob=0.70,
        breach_threshold=0.50,
        direction="below",
        status="monitoring",
    )
    db_session.add(hyp)
    # Legacy row: raw_payload carries no "triage" key and must still serialize cleanly.
    legacy_event = Event(
        twin_id=twin.id,
        monitor_id=None,
        external_id="legacy:evt:001",
        source="parallel_monitor",
        severity="info",
        title="Legacy Signal With Raw Excerpt",
        summary="Raw municipal docket excerpt from an earlier triage run.",
        raw_payload={"monitor_events": []},
        citations=[],
        triage_status="pending",
        occurred_at=utcnow(),
    )
    db_session.add(legacy_event)
    await db_session.commit()

    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "srch_atl_001",
                "results": [
                    {
                        "url": "https://example.org/atlanta/lab-permit",
                        "title": "West Midtown Lab Conversion Docket",
                        "publish_date": "2025-04-02",
                        "excerpts": [
                            "## Docket 2025\\-114\n\n**Approved** "
                            "[44,000 SF lab](https://example.org/atlanta/lab-permit) \\.\n"
                            "- Two buildings \\+ shell space"
                        ],
                    }
                ],
            },
        )
    )

    decision_summary = (
        "**West Midtown lab supply is expanding against a softening submarket.**\n"
        "- 44,000 SF lab conversion approved under Docket 2025-114.\n"
        "- Two buildings plus shell space add supply within 3 miles of the asset."
    )
    decision_payload = {
        "severity": "alert",
        "summary": decision_summary,
        "material_impact": True,
        "hypothesis_updates": [
            {
                "hypothesis_id": str(hyp.id),
                "new_prob": 0.44,
                "rationale": (
                    "**New 44k SF lab supply pressures West Midtown vacancy.**\n"
                    "- Docket 2025-114 adds 44,000 SF of competing lab space."
                ),
                "citations": [
                    {
                        "title": "West Midtown Lab Conversion Docket",
                        "url": "https://example.org/atlanta/lab-permit",
                        "excerpt": "Approved 44,000 SF lab conversion.",
                    }
                ],
            }
        ],
        "recommended_action": (
            "Re-underwrite 2027 lab rent assumptions and verify the tenant pipeline for phase two."
        ),
    }
    triage_model = _make_triage_function_model(decision_payload)

    async for client in _build_test_client(db_session, test_settings, triage_model=triage_model):
        await _unlock_client(client)
        res = await client.post(
            f"/api/twins/{twin.slug}/deep-research",
            json={"focus_prompt": "west midtown lab permits", "search_mode": "fast"},
        )
        assert res.status_code == 200
        body = res.json()

        # Triage output always replaces the raw search-excerpt summary.
        expected_action = decision_payload["recommended_action"]
        assert body["event"]["summary"] == decision_summary
        assert body["event"]["recommended_action"] == expected_action
        assert body["event"]["hypothesis_deltas"] == [
            {
                "hypothesis_id": str(hyp.id),
                "hypothesis_title": hyp.title,
                "previous_prob": 0.70,
                "new_prob": 0.44,
                "delta": -0.26,
                "status": "breached",
            }
        ]
        # Raw search excerpts stay available in the citation payload, cleaned of scrape noise.
        excerpt = body["event"]["citations"][0]["excerpt"]
        assert "##" not in excerpt
        assert "**" not in excerpt
        assert "https://example.org/atlanta/lab-permit" not in excerpt
        assert "44,000 SF lab" in excerpt

        stored_event = await db_session.get(Event, uuid.UUID(body["event"]["id"]))
        assert stored_event is not None
        assert stored_event.summary == decision_summary
        assert isinstance(stored_event.raw_payload, dict)
        assert stored_event.raw_payload["triage"]["summary"] == decision_summary
        assert stored_event.raw_payload["triage"]["recommended_action"] == expected_action
        assert stored_event.raw_payload["triage"]["material_impact"] is True
        assert stored_event.raw_payload["results"][0]["url"] == (
            "https://example.org/atlanta/lab-permit"
        )

        # GET /api/twins/{slug} lifts the same triage metadata and tolerates legacy rows.
        detail = await client.get(f"/api/twins/{twin.slug}")
        assert detail.status_code == 200
        events_by_id = {item["id"]: item for item in detail.json()["events"]}
        refreshed = events_by_id[body["event"]["id"]]
        assert refreshed["recommended_action"] == expected_action
        assert len(refreshed["hypothesis_deltas"]) == 1

        legacy = events_by_id[str(legacy_event.id)]
        assert legacy["summary"] == "Raw municipal docket excerpt from an earlier triage run."
        assert legacy["recommended_action"] is None
        assert legacy["hypothesis_deltas"] == []


@respx.mock
async def test_deep_research_stream_emits_phase_result_done_sse_frames(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify POST /api/twins/{slug}/deep-research/stream streams phase -> result -> done."""
    twin = Twin(
        slug="seattle-waterfront-lab",
        name="Seattle Waterfront Lab",
        asset_class="Life Sciences",
        market="Seattle, WA",
        submarket="South Lake Union",
        thesis_summary="Lab conversion thesis tracked via public permits and leasing releases.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="South Lake Union lab vacancy stays below 12%",
        category="supply",
        current_prob=0.68,
        breach_threshold=0.45,
        direction="below",
        status="monitoring",
    )
    db_session.add(hyp)
    await db_session.commit()

    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "srch_sea_001",
                "results": [
                    {
                        "url": "https://example.org/seattle/slu-lab-permit",
                        "title": "South Lake Union Lab Conversion Approval",
                        "publish_date": "2025-03-04",
                        "excerpts": [
                            "## SLU Lab Conversion\n\n**Approved** 88\\.5k SF lab \\+ "
                            "office conversion \\.\n\\- Deliveries stay muted \\*"
                        ],
                    }
                ],
            },
        )
    )

    decision_summary = (
        "**South Lake Union lab conversion pressure has escalated.**\n"
        "- 88.5k SF conversion approved on 2025-03-04.\n"
        "- Submarket lab vacancy now tracks toward the 12% breach line."
    )
    decision_payload = {
        "severity": "alert",
        "summary": decision_summary,
        "material_impact": True,
        "hypothesis_updates": [
            {
                "hypothesis_id": str(hyp.id),
                "new_prob": 0.41,
                "rationale": "**88.5k SF conversion directly pressures SLU lab vacancy.**",
                "citations": [
                    {
                        "title": "South Lake Union Lab Conversion Approval",
                        "url": "https://example.org/seattle/slu-lab-permit",
                        "excerpt": "Approved 88.5k SF lab plus office conversion.",
                    }
                ],
            }
        ],
        "recommended_action": (
            "Re-underwrite lab lease-up timing and review the 2026 renewal roster."
        ),
    }
    triage_model = _make_triage_function_model(decision_payload)

    async for client in _build_test_client(db_session, test_settings, triage_model=triage_model):
        # 1. Locked -> 401 before any stream starts
        locked = await client.post(
            f"/api/twins/{twin.slug}/deep-research/stream",
            json={"focus_prompt": "south lake union lab permits"},
        )
        assert locked.status_code == 401

        # 2. Unlock cookie -> SSE stream
        await _unlock_client(client)
        res = await client.post(
            f"/api/twins/{twin.slug}/deep-research/stream",
            json={"focus_prompt": "south lake union lab permits", "search_mode": "fast"},
        )
        assert res.status_code == 200
        assert "text/event-stream" in res.headers.get("content-type", "")
        assert res.headers.get("cache-control") == "no-cache"
        assert res.headers.get("x-accel-buffering") == "no"

        events = _parse_sse_events(res.text)
        assert [name for name, _ in events] == [
            "phase",
            "phase",
            "phase",
            "phase",
            "result",
            "done",
        ]

        phases = [data for name, data in events if name == "phase"]
        assert [phase["phase"] for phase in phases] == [
            "initializing",
            "searching",
            "sources_found",
            "triaging",
        ]
        assert phases[0]["message"] == "Preparing deep research queries..."
        assert phases[1]["queries"][0] == "Seattle, WA Life Sciences south lake union lab permits"
        assert phases[2]["source_count"] == 1
        assert phases[2]["sources"] == [
            {
                "title": "South Lake Union Lab Conversion Approval",
                "url": "https://example.org/seattle/slu-lab-permit",
            }
        ]
        assert phases[3]["message"] == "Evaluating 1 underwriting hypotheses..."

        result_data = next(data for name, data in events if name == "result")
        assert result_data["twin_slug"] == twin.slug
        assert result_data["search_result_count"] == 1
        assert result_data["updated_hypotheses"] == 1
        assert result_data["breached_hypotheses"] == 1
        assert result_data["event"]["summary"] == decision_summary
        assert result_data["event"]["recommended_action"] == decision_payload["recommended_action"]
        assert result_data["event"]["hypothesis_deltas"][0]["delta"] == round(0.41 - 0.68, 4)
        assert result_data["twin"]["hypotheses"][0]["current_prob"] == 0.41
        assert result_data["twin"]["hypotheses"][0]["status"] == "breached"

        excerpt = result_data["event"]["citations"][0]["excerpt"]
        assert "##" not in excerpt
        assert "**" not in excerpt
        assert "\\" not in excerpt
        assert "88.5k SF lab" in excerpt

        done_data = next(data for name, data in events if name == "done")
        assert done_data["agent_run_id"] == result_data["agent_run_id"]
        assert done_data["event_id"] == result_data["event"]["id"]

        saved_event = await db_session.get(Event, uuid.UUID(done_data["event_id"]))
        assert saved_event is not None
        assert saved_event.triage_status == "triaged"
        assert saved_event.source == "deep_research"

        saved_run = await db_session.get(AgentRun, uuid.UUID(done_data["agent_run_id"]))
        assert saved_run is not None
        assert saved_run.agent_name == "triage"
        assert saved_run.status == "completed"


@respx.mock
async def test_deep_research_stream_emits_error_frame_and_commits_failed_triage(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify a failing triage pass emits an SSE error frame and persists the failed audit row."""
    twin = Twin(
        slug="denver-ri-no-storage",
        name="Denver RiNo Storage",
        asset_class="Self-Storage",
        market="Denver, CO",
        thesis_summary="Self-storage supply thesis tracked through public permit filings.",
    )
    db_session.add(twin)
    await db_session.flush()

    hyp = Hypothesis(
        twin_id=twin.id,
        title="RiNo self-storage supply growth stays below 6%",
        category="supply",
        current_prob=0.60,
        breach_threshold=0.40,
        direction="below",
        status="monitoring",
    )
    db_session.add(hyp)
    await db_session.commit()

    respx.post("https://api.parallel.ai/v1/search").mock(
        return_value=httpx.Response(
            200,
            json={
                "search_id": "srch_den_001",
                "results": [
                    {
                        "url": "https://example.org/denver/storage-permit",
                        "title": "RiNo Storage Permit Filing",
                        "publish_date": "2025-05-20",
                        "excerpts": ["**Approved** 96\\.5k SF self\\-storage facility \\."],
                    }
                ],
            },
        )
    )

    def _failing_responder(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        raise RuntimeError("Simulated triage model outage")

    failing_model = FunctionModel(_failing_responder, model_name="function:test-triage-failure")

    async for client in _build_test_client(db_session, test_settings, triage_model=failing_model):
        await _unlock_client(client)
        res = await client.post(
            f"/api/twins/{twin.slug}/deep-research/stream",
            json={"focus_prompt": "rino storage permits", "search_mode": "fast"},
        )
        assert res.status_code == 200

        events = _parse_sse_events(res.text)
        assert [name for name, _ in events] == [
            "phase",
            "phase",
            "phase",
            "phase",
            "error",
        ]
        error = events[-1][1]
        assert error["code"] == "deep_research_failed"
        assert error["event_id"] is not None

        failed_event = await db_session.get(Event, uuid.UUID(error["event_id"]))
        assert failed_event is not None
        assert failed_event.triage_status == "failed"
        assert failed_event.summary.startswith("RiNo Storage Permit Filing:")
        assert "triage" not in (failed_event.raw_payload or {})

        failed_run = await db_session.scalar(
            select(AgentRun).where(
                AgentRun.event_id == failed_event.id, AgentRun.agent_name == "triage"
            )
        )
        assert failed_run is not None
        assert failed_run.status == "failed"
