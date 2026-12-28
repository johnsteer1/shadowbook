"""Tests for webhook triage agent, Parallel webhook receiver, and twin mutation routes."""

from __future__ import annotations

import hashlib
import hmac
import json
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
from shadowbook.api.routes.webhooks_parallel import _verify_webhook_signature
from shadowbook.config import Settings, get_settings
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
