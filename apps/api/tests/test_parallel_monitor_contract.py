"""Live-monitor contract tests using Parallel's documented payloads, headers, and signatures.

Shapes are copied from https://docs.parallel.ai/monitor-api/monitor-webhooks.md and
https://docs.parallel.ai/resources/webhook-setup.md, not from Shadowbook's own event format.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
import respx
from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, FunctionModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from shadowbook.api.dependencies import get_accounting_session_factory, get_triage_model_override
from shadowbook.api.routes.webhooks_parallel import _verify_webhook_signature
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import Event, Monitor, Twin
from shadowbook.db.session import get_db
from shadowbook.main import create_app

MONITOR_ID = "monitor_b0079f70195e4258a3b982c1b6d8bd3a"
GROUP_ID = "mevtgrp_35ab7d16b00f412b9d6b6c0eff1f49733b5cf0b02056a29c"
EVENTS_URL = f"https://api.parallel.ai/v1/monitors/{MONITOR_ID}/events"
WEBHOOK_PATH = "/api/webhooks/parallel"


def _finding(event_id: str, content: str, url: str) -> dict[str, Any]:
    return {
        "event_id": event_id,
        "event_group_id": GROUP_ID,
        "event_date": "2025-12-10",
        "event_type": "event_stream",
        "output": {
            "type": "text",
            "content": content,
            "basis": [
                {
                    "field": "output",
                    "citations": [{"title": None, "url": url, "excerpts": ["Approved 7-0."]}],
                    "reasoning": "Commission minutes confirm the vote.",
                    "confidence": "high",
                }
            ],
        },
    }


FINDINGS = {
    "events": [
        _finding("mevt_1", "Goodyear approved a 2.1M SF logistics park.", "https://example.org/a"),
        _finding("mevt_2", "Council advanced an impact fee increase.", "https://example.org/b"),
    ]
}


def _callback(event_type: str = "monitor.event.detected") -> bytes:
    event = (
        {"event_group_id": GROUP_ID}
        if event_type == "monitor.event.detected"
        else {"type": "completion", "monitor_ts": "completed_2025-01-15T10:30:00Z"}
    )
    return json.dumps(
        {
            "type": event_type,
            "timestamp": "2025-12-10T19:00:36.199543+00:00",
            "data": {"monitor_id": MONITOR_ID, "event": event, "metadata": None},
        }
    ).encode()


def _headers(body: bytes, settings: Settings) -> dict[str, str]:
    key = base64.b64decode(settings.parallel_webhook_secret.removeprefix("whsec_"))
    signed = b"whevent_abc123.1751498975." + body
    signature = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return {
        "content-type": "application/json",
        "webhook-id": "whevent_abc123",
        "webhook-timestamp": "1751498975",
        "webhook-signature": f"v1,{signature}",
    }


@pytest.fixture
async def twin(db_session: AsyncSession) -> Twin:
    twin = Twin(
        slug="phoenix-west",
        name="Phoenix West",
        asset_class="Industrial",
        market="Phoenix, AZ",
        thesis_summary="Track competing warehouse supply.",
    )
    db_session.add(twin)
    await db_session.flush()
    db_session.add(
        Monitor(twin_id=twin.id, parallel_monitor_id=MONITOR_ID, name="Permits", query="permits")
    )
    await db_session.commit()
    return twin


@pytest.fixture
def prompts() -> list[str]:
    """Prompts the triage model received."""
    return []


@pytest.fixture
async def client(
    db_session: AsyncSession, test_settings: Settings, prompts: list[str]
) -> AsyncIterator[httpx.AsyncClient]:
    def _triage(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        prompts.append(str(messages[0]))
        decision = {
            "severity": "watch",
            "summary": "New supply.",
            "material_impact": True,
            "hypothesis_updates": [],
            "recommended_action": "Review.",
        }
        return ModelResponse(
            parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=decision)]
        )

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    app = create_app(enable_telemetry=False)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None
    app.dependency_overrides[get_triage_model_override] = lambda: FunctionModel(_triage)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as http:
        yield http


@respx.mock
async def test_callback_fetches_findings_before_triage_and_deduplicates(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
    twin: Twin,
    prompts: list[str],
) -> None:
    route = respx.get(EVENTS_URL, params={"event_group_id": GROUP_ID}).mock(
        return_value=httpx.Response(200, json=FINDINGS)
    )
    body = _callback()

    first = await client.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
    assert first.status_code == 200, first.text
    assert first.json()["status"] == "processed"

    event = (await db_session.execute(select(Event))).scalar_one()
    assert event.twin_id == twin.id
    assert event.external_id == GROUP_ID
    assert event.title == "Goodyear approved a 2.1M SF logistics park."
    # Triage output is canonical display copy; the raw findings stay in raw_payload.
    assert event.summary == "New supply."
    assert [c["url"] for c in event.citations] == ["https://example.org/a", "https://example.org/b"]
    assert event.citations[0]["excerpt"] == "Approved 7-0."
    assert event.raw_payload["monitor_events"] == FINDINGS["events"]
    assert event.raw_payload["triage"]["summary"] == "New supply."
    assert "2.1M SF logistics park" in prompts[0]
    assert "impact fee increase" in prompts[0]

    replay = await client.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
    assert replay.json()["status"] == "duplicate"
    assert route.call_count == 1
    assert len(prompts) == 1


@respx.mock
@pytest.mark.parametrize(
    "bad_response",
    [
        httpx.Response(500),
        httpx.Response(404),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json={"events": []}),
    ],
)
async def test_failed_fetch_is_retryable_and_recovers(
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
    twin: Twin,
    bad_response: httpx.Response,
) -> None:
    """Parallel only redelivers on 5xx, and a failed fetch must not leave an empty event behind."""
    respx.get(EVENTS_URL).mock(side_effect=[bad_response, httpx.Response(200, json=FINDINGS)])
    body = _callback()

    failed = await client.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
    assert failed.status_code in {502, 503}
    assert await db_session.scalar(select(func.count(Event.id))) == 0

    retried = await client.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
    assert retried.json()["status"] == "processed"


@respx.mock
async def test_replayed_callback_cannot_restart_failing_triage_forever(
    db_session: AsyncSession, test_settings: Settings, twin: Twin
) -> None:
    calls = 0

    def _failing_triage(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        nonlocal calls
        calls += 1
        raise RuntimeError("Simulated LLM outage")

    async def _override_db() -> AsyncIterator[AsyncSession]:
        yield db_session

    respx.get(EVENTS_URL).mock(return_value=httpx.Response(200, json=FINDINGS))
    app = create_app(enable_telemetry=False)
    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: test_settings
    app.dependency_overrides[get_accounting_session_factory] = lambda: None
    app.dependency_overrides[get_triage_model_override] = lambda: FunctionModel(_failing_triage)
    body = _callback()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://testserver"
    ) as http:
        codes = [
            (
                await http.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
            ).status_code
            for _ in range(17)
        ]
    assert codes == [502] * 15 + [200] * 2
    assert calls == 15


async def test_execution_status_callbacks_are_acknowledged_without_triage(
    client: httpx.AsyncClient, test_settings: Settings, twin: Twin, prompts: list[str]
) -> None:
    body = _callback("monitor.execution.completed")
    res = await client.post(WEBHOOK_PATH, content=body, headers=_headers(body, test_settings))
    assert res.status_code == 200
    assert res.json()["status"] == "ignored"
    assert prompts == []


async def test_tampered_or_wrongly_keyed_callbacks_are_rejected(
    client: httpx.AsyncClient, test_settings: Settings, twin: Twin
) -> None:
    body = _callback()
    headers = _headers(body, test_settings)
    other_key = test_settings.model_copy(update={"parallel_webhook_secret": "whsec_b3RoZXI="})
    for content, bad_headers in [
        (body + b" ", headers),
        (body, {**headers, "webhook-id": "whevent_other"}),
        (body, {**headers, "webhook-signature": "garbage"}),
        (body, _headers(body, other_key)),
    ]:
        res = await client.post(WEBHOOK_PATH, content=content, headers=bad_headers)
        assert res.status_code == 401


def test_signature_matches_published_standard_webhooks_vector(test_settings: Settings) -> None:
    """Published vector, so the check does not depend on this repo's own signing code."""

    def _request(signature: str) -> Request:
        return Request(
            {
                "type": "http",
                "headers": [
                    (b"webhook-id", b"msg_p5jXN8AQM9LWM0D4loKWxJek"),
                    (b"webhook-timestamp", b"1614265330"),
                    (b"webhook-signature", signature.encode()),
                ],
            }
        )

    vector = "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="
    body = b'{"test": 2432232314}'
    _verify_webhook_signature(_request(vector), body, test_settings)
    # Two signatures are sent while a secret is being rotated.
    _verify_webhook_signature(_request(f"v1,b3RoZXI= {vector}"), body, test_settings)


async def _promote(client: httpx.AsyncClient, *, register: bool) -> httpx.Response:
    await client.post("/api/auth/unlock", json={"access_code": "test-secret-code"})
    return await client.post(
        "/api/twins/promote",
        json={
            "name": "Houston Park",
            "asset_class": "Industrial",
            "market": "Houston, TX",
            "thesis_summary": "Public permit tracking.",
            "register_parallel_monitor": register,
        },
    )


@respx.mock
async def test_registration_subscribes_to_detected_events(client: httpx.AsyncClient) -> None:
    route = respx.post("https://api.parallel.ai/v1/monitors").mock(
        return_value=httpx.Response(201, json={"monitor_id": MONITOR_ID, "status": "active"})
    )
    created = await _promote(client, register=True)
    assert created.status_code == 201
    assert created.json()["monitors"][0]["status"] == "active"
    webhook = json.loads(route.calls.last.request.content)["webhook"]
    assert webhook["event_types"] == ["monitor.event.detected"]
    assert webhook["url"].endswith(WEBHOOK_PATH)


async def test_unregistered_monitor_is_not_reported_as_active(client: httpx.AsyncClient) -> None:
    created = await _promote(client, register=False)
    assert created.status_code == 201
    monitor = created.json()["monitors"][0]
    assert monitor["parallel_monitor_id"] is None
    assert monitor["status"] == "unregistered"


@respx.mock
async def test_registration_refused_when_callbacks_could_not_be_verified(
    client: httpx.AsyncClient, test_settings: Settings
) -> None:
    test_settings.parallel_webhook_secret = ""
    route = respx.post("https://api.parallel.ai/v1/monitors")
    res = await _promote(client, register=True)
    assert res.status_code == 503
    assert "PARALLEL_WEBHOOK_SECRET" in res.json()["detail"]
    assert not route.called
