"""Tests for HMAC feedback signing, Graph Mail & Teams adapters, webhooks, and scheduled jobs."""

from __future__ import annotations

import hashlib
import hmac
import json
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import respx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.channels.graph_mail import (
    ATTACHMENT_REJECTION_MESSAGE,
    GraphMailAdapter,
    check_inbound_mail_attachments,
)
from shadowbook.channels.signing import (
    InvalidFeedbackTokenError,
    build_feedback_url,
    sign_feedback_token,
    verify_feedback_token,
)
from shadowbook.channels.teams import TeamsAdapter, build_alert_card
from shadowbook.config import Settings
from shadowbook.db.models import (
    AltDataSnapshot,
    ApiUsageLedger,
    Event,
    Feedback,
    Hypothesis,
    Subscription,
    Twin,
)
from shadowbook.schemas.channels import DigestAlertItem


def test_hmac_feedback_token_signing_verification_and_url(test_settings: Settings) -> None:
    """Verify HMAC token roundtrip, tamper rejection, expiry rejection, and URL builder."""
    twin_id = uuid.uuid4()
    event_id = uuid.uuid4()
    run_id = uuid.uuid4()

    token = sign_feedback_token(
        test_settings,
        rating="Critical_Catch",
        twin_id=twin_id,
        event_id=event_id,
        agent_run_id=run_id,
        channel="Teams",
    )
    verified = verify_feedback_token(test_settings, token)
    assert verified.rating == "critical_catch"
    assert verified.channel == "teams"
    assert verified.twin_id == twin_id
    assert verified.event_id == event_id
    assert verified.agent_run_id == run_id

    # Tampered signature
    tampered = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
    with pytest.raises(InvalidFeedbackTokenError, match="signature"):
        verify_feedback_token(test_settings, tampered)

    # Tampered payload
    parts = token.split(".")
    bad_payload_token = f"{parts[0]}.{parts[1][:-1]}X.{parts[2]}"
    with pytest.raises(InvalidFeedbackTokenError):
        verify_feedback_token(test_settings, bad_payload_token)

    # Expired token
    expired_token = sign_feedback_token(
        test_settings,
        rating="useful",
        expires_in_seconds=-60,
    )
    with pytest.raises(InvalidFeedbackTokenError, match="expired"):
        verify_feedback_token(test_settings, expired_token)

    # Unicode/malformed token rejected safely
    with pytest.raises(InvalidFeedbackTokenError):
        verify_feedback_token(test_settings, "v1.café.sig")

    # Helper URL builder anchors on public_web_url
    url = build_feedback_url(
        test_settings,
        rating="useful",
        twin_id=twin_id,
        channel="email",
    )
    parsed = urlparse(url)
    assert url.startswith(f"{test_settings.public_web_url.rstrip('/')}/api/feedback?")
    query_token = parse_qs(parsed.query)["token"][0]
    assert verify_feedback_token(test_settings, query_token).twin_id == twin_id


def test_check_inbound_mail_attachments_helper() -> None:
    """Verify strict attachment detection across snake_case, camelCase, lists, and nested keys."""
    assert check_inbound_mail_attachments({"hasAttachments": True}) is True
    assert check_inbound_mail_attachments({"has_attachments": True}) is True
    assert check_inbound_mail_attachments({"attachments": [{"name": "rent_roll.xlsx"}]}) is True
    assert check_inbound_mail_attachments({"attachmentCount": 1}) is True
    assert check_inbound_mail_attachments({"message": {"hasAttachments": True}}) is True
    assert (
        check_inbound_mail_attachments(
            {"has_attachments": False, "attachments": [], "subject": "Public link"}
        )
        is False
    )


async def test_graph_mail_webhook_rejects_attachments_hard_invariant(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Reject inbound emails with has_attachments=True or non-empty attachments (HTTP 400)."""
    headers = {"X-Webhook-Secret": test_settings.webhook_secret}

    r_flag = await api_client.post(
        "/api/webhooks/graph-mail",
        headers=headers,
        json={
            "external_id": "msg-attach-flag-1",
            "subject": "Quarterly filing",
            "body_text": "See attached file",
            "has_attachments": True,
        },
    )
    assert r_flag.status_code == 400
    assert r_flag.json()["detail"] == ATTACHMENT_REJECTION_MESSAGE

    r_camel = await api_client.post(
        "/api/webhooks/graph-mail",
        headers=headers,
        json={
            "id": "msg-attach-camel-2",
            "subject": "Broker email",
            "bodyPreview": "Attachment included",
            "hasAttachments": True,
        },
    )
    assert r_camel.status_code == 400
    assert r_camel.json()["detail"] == ATTACHMENT_REJECTION_MESSAGE

    r_list = await api_client.post(
        "/api/webhooks/graph-mail",
        headers=headers,
        json={
            "external_id": "msg-attach-list-3",
            "subject": "Permit packet",
            "body_text": "Packet enclosed",
            "has_attachments": False,
            "attachments": [{"name": "packet.pdf", "contentType": "application/pdf"}],
        },
    )
    assert r_list.status_code == 400
    assert r_list.json()["detail"] == ATTACHMENT_REJECTION_MESSAGE

    # Verify zero events were persisted
    event_count = await db_session.scalar(
        select(func.count(Event.id)).where(Event.source == "graph_mail")
    )
    assert event_count == 0


async def test_graph_mail_webhook_ingestion_dedup_and_secret_enforcement(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Attachment-free Graph Mail webhook enforces secret, ingests event, and deduplicates."""
    twin = Twin(
        slug="phoenix-west-industrial",
        name="West Valley Logistics",
        asset_class="Industrial",
        market="Phoenix, AZ",
        thesis_summary="Public zoning and municipal permit tracked logistics twin.",
    )
    db_session.add(twin)
    await db_session.commit()

    payload = {
        "external_id": "graph-msg-9001",
        "subject": "City Council approves West Valley substation",
        "body_text": "Public council minutes: https://phoenix.gov/minutes/2025-substation",
        "sender": "alerts@public-briefing.org",
        "twin_slug": twin.slug,
        "severity": "alert",
        "has_attachments": False,
        "attachments": [],
    }

    # Missing secret -> 401
    r_no_auth = await api_client.post("/api/webhooks/graph-mail", json=payload)
    assert r_no_auth.status_code == 401

    # Wrong secret -> 401
    r_bad_auth = await api_client.post(
        "/api/webhooks/graph-mail",
        headers={"X-Webhook-Secret": "wrong-secret"},
        json=payload,
    )
    assert r_bad_auth.status_code == 401

    # Valid HMAC X-Shadowbook-Signature header -> 200
    raw_body = json.dumps(payload).encode("utf-8")
    sig = hmac.new(
        test_settings.webhook_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    r_ok = await api_client.post(
        "/api/webhooks/graph-mail",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-Shadowbook-Signature": f"sha256={sig}",
        },
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["accepted"] is True
    assert body["deduplicated"] is False
    assert body["external_id"] == "graph-msg-9001"
    assert body["twin_id"] == str(twin.id)

    # Verify stored Event row and extracted public citation
    saved = await db_session.get(Event, uuid.UUID(body["event_id"]))
    assert saved is not None
    assert saved.source == "graph_mail"
    assert saved.raw_payload["has_attachments"] is False
    assert any(c["url"] == "https://phoenix.gov/minutes/2025-substation" for c in saved.citations)

    # Duplicate external_id -> deduplicated=True, same event_id, single DB row
    r_dup = await api_client.post(
        "/api/webhooks/graph-mail",
        headers={"X-Webhook-Secret": test_settings.webhook_secret},
        json=payload,
    )
    assert r_dup.status_code == 200
    dup_body = r_dup.json()
    assert dup_body["deduplicated"] is True
    assert dup_body["event_id"] == body["event_id"]

    total_events = await db_session.scalar(
        select(func.count(Event.id)).where(Event.external_id == "graph-msg-9001")
    )
    assert total_events == 1


@respx.mock
async def test_graph_mail_adapter_dry_run_and_live_mode(test_settings: Settings) -> None:
    """GraphMailAdapter dry-runs when unconfigured and sends via Graph API when configured."""
    item = DigestAlertItem(
        twin_id=uuid.uuid4(),
        twin_slug="austin-tech-park",
        twin_name="Austin Tech Park",
        severity="alert",
        title="New 600k SF speculative permit filed",
        summary="Public building permit filed in submarket.",
        hypothesis_facts=[{"title": "Supply Prob", "value": "38% (breach < 40%)"}],
    )

    # 1. Dry-run mode (no Azure env vars set; respx has zero routes so any HTTP call would fail)
    async with GraphMailAdapter(test_settings) as dry_adapter:
        assert dry_adapter.is_configured is False
        dry_res = await dry_adapter.send_daily_digest(
            to_recipients=["ic@example.org"],
            subject="Daily Digest Preview",
            items=[item],
            active_twins_count=3,
            breached_hypotheses_count=1,
            recent_alerts_count=2,
        )
    assert dry_res.channel == "email"
    assert dry_res.mode == "dry_run"
    assert dry_res.delivered is False
    assert dry_res.html_preview is not None
    assert "Austin Tech Park" in dry_res.html_preview
    assert "/api/feedback?token=" in dry_res.html_preview
    assert dry_res.text_preview is not None

    # 2. Live mode with respx mocks
    live_settings = test_settings.model_copy(
        update={
            "azure_tenant_id": "tenant-123",
            "azure_client_id": "client-456",
            "azure_client_secret": "secret-789",
            "graph_mailbox_address": "shadowbook@example.org",
        }
    )
    token_route = respx.post("https://login.microsoftonline.com/tenant-123/oauth2/v2.0/token").mock(
        return_value=httpx.Response(200, json={"access_token": "graph-bearer-token"})
    )
    send_route = respx.post(
        "https://graph.microsoft.com/v1.0/users/shadowbook%40example.org/sendMail"
    ).mock(return_value=httpx.Response(202))

    async with GraphMailAdapter(live_settings) as live_adapter:
        assert live_adapter.is_configured is True
        live_res = await live_adapter.send_daily_digest(
            to_recipients=["ic@example.org"],
            subject="Daily Digest Live",
            items=[item],
            active_twins_count=3,
            breached_hypotheses_count=1,
            recent_alerts_count=2,
        )

    assert token_route.called
    assert send_route.called
    assert live_res.mode == "live"
    assert live_res.delivered is True
    assert live_res.status_code == 202


@respx.mock
async def test_teams_adapter_card_generation_dry_run_and_live_mode(
    test_settings: Settings,
) -> None:
    """TeamsAdapter builds Adaptive Card v1.4 with feedback buttons, dry-runs, and sends live."""
    twin_id = uuid.uuid4()
    event_id = uuid.uuid4()

    card = build_alert_card(
        test_settings,
        twin_name="Sunbelt Multifamily Twin",
        severity="critical",
        headline="Concession spike detected",
        summary="Public lease-up listings show 8 weeks free concessions.",
        hypothesis_facts=[
            {"title": "Rent Growth Thesis", "value": "31% (breached < 35%)"},
            {"title": "Market", "value": "Charlotte, NC"},
        ],
        twin_id=twin_id,
        twin_slug="sunbelt-multifamily",
        event_id=event_id,
    )
    assert card["type"] == "AdaptiveCard"
    assert card["version"] == "1.4"
    actions = {a["title"]: a["url"] for a in card["actions"]}
    assert set(actions.keys()) == {"Permalink Brief", "Useful", "Critical Catch", "Noise"}
    assert actions["Permalink Brief"].endswith(f"/briefs/{event_id}")

    # Every feedback button URL carries a valid signed token for channel="teams"
    for label, expected_rating in [
        ("Useful", "useful"),
        ("Critical Catch", "critical_catch"),
        ("Noise", "noise"),
    ]:
        token = parse_qs(urlparse(actions[label]).query)["token"][0]
        verified = verify_feedback_token(test_settings, token)
        assert verified.rating == expected_rating
        assert verified.channel == "teams"
        assert verified.twin_id == twin_id
        assert verified.event_id == event_id

    # Dry-run mode when TEAMS_WEBHOOK_URL is unset (zero external calls)
    async with TeamsAdapter(test_settings) as dry_teams:
        assert dry_teams.is_configured is False
        dry_res = await dry_teams.send_alert_card(
            twin_name="Sunbelt Multifamily Twin",
            severity="alert",
            summary="Dry-run test summary.",
            twin_id=twin_id,
            event_id=event_id,
        )
    assert dry_res.channel == "teams"
    assert dry_res.mode == "dry_run"
    assert dry_res.delivered is False
    assert dry_res.card_payload is not None
    assert dry_res.card_payload["version"] == "1.4"

    # Live mode with respx mock
    webhook_url = "https://outlook.office.com/webhook/test-channel-hook"
    live_settings = test_settings.model_copy(update={"teams_webhook_url": webhook_url})
    hook_route = respx.post(webhook_url).mock(return_value=httpx.Response(200, text="1"))

    async with TeamsAdapter(live_settings) as live_teams:
        assert live_teams.is_configured is True
        live_res = await live_teams.send_alert_card(
            twin_name="Sunbelt Multifamily Twin",
            severity="critical",
            summary="Live Teams alert delivery.",
            twin_id=twin_id,
            event_id=event_id,
        )

    assert hook_route.called
    sent_json = json.loads(hook_route.calls.last.request.content.decode("utf-8"))
    assert sent_json["type"] == "message"
    assert sent_json["attachments"][0]["contentType"] == "application/vnd.microsoft.card.adaptive"
    assert sent_json["attachments"][0]["content"]["version"] == "1.4"
    assert live_res.mode == "live"
    assert live_res.delivered is True
    assert live_res.status_code == 200


async def test_teams_webhook_feedback_and_alert_note_handling(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """POST /api/webhooks/teams enforces secret and handles feedback actions and alert notes."""
    twin = Twin(
        slug="dallas-data-center-twin",
        name="Dallas Hyperscale Campus",
        asset_class="Data Center",
        market="Dallas, TX",
        thesis_summary="ERCOT queue and substation buildout twin.",
    )
    db_session.add(twin)
    await db_session.commit()

    # Unauthorized -> 401
    r_unauth = await api_client.post(
        "/api/webhooks/teams",
        json={"action_type": "feedback", "rating": "useful", "twin_id": str(twin.id)},
    )
    assert r_unauth.status_code == 401

    headers = {"X-Webhook-Secret": test_settings.webhook_secret}

    # Feedback action -> inserts Feedback row with channel="teams"
    r_fb = await api_client.post(
        "/api/webhooks/teams",
        headers=headers,
        json={
            "action_type": "feedback",
            "rating": "critical_catch",
            "comment": "Caught ERCOT delay ahead of press release.",
            "twin_id": str(twin.id),
            "actor_label": "analyst@example.org",
        },
    )
    assert r_fb.status_code == 200
    fb_body = r_fb.json()
    assert fb_body["accepted"] is True
    assert fb_body["kind"] == "feedback"
    saved_fb = await db_session.get(Feedback, uuid.UUID(fb_body["feedback_id"]))
    assert saved_fb is not None
    assert saved_fb.channel == "teams"
    assert saved_fb.rating == "critical_catch"

    # Alert note -> inserts Event row with source="teams" and deduplicates
    note_payload = {
        "action_type": "alert_note",
        "external_id": "teams-note-42",
        "twin_slug": twin.slug,
        "title": "ERCOT queue update posted",
        "text": "See public docket https://ercot.com/public/docket-42",
        "severity": "watch",
    }
    r_note = await api_client.post("/api/webhooks/teams", headers=headers, json=note_payload)
    assert r_note.status_code == 200
    note_body = r_note.json()
    assert note_body["kind"] == "event"
    assert note_body["deduplicated"] is False

    saved_ev = await db_session.get(Event, uuid.UUID(note_body["event_id"]))
    assert saved_ev is not None
    assert saved_ev.source == "teams"
    assert saved_ev.twin_id == twin.id

    r_note_dup = await api_client.post("/api/webhooks/teams", headers=headers, json=note_payload)
    assert r_note_dup.status_code == 200
    assert r_note_dup.json()["deduplicated"] is True
    assert r_note_dup.json()["event_id"] == note_body["event_id"]


async def test_feedback_get_and_post_endpoints(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify GET /api/feedback (signed, idempotent, tamper/expiry) and POST /api/feedback."""
    twin = Twin(
        slug="miami-coastal-retail",
        name="Miami Coastal Retail",
        asset_class="Retail",
        market="Miami, FL",
        thesis_summary="Public foot-traffic and insurance filing twin.",
    )
    db_session.add(twin)
    await db_session.flush()

    event = Event(
        twin_id=twin.id,
        source="parallel_monitor",
        severity="alert",
        title="Property insurance rate filing approved",
        summary="Public state insurance regulator docket approved +18% renewal rate.",
    )
    db_session.add(event)
    await db_session.commit()

    valid_token = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin.id,
        event_id=event.id,
        channel="email",
    )

    # First click persists Feedback row
    r_first = await api_client.get("/api/feedback", params={"token": valid_token})
    assert r_first.status_code == 200
    b1 = r_first.json()
    assert b1["rating"] == "useful"
    assert b1["channel"] == "email"
    assert b1["twin_id"] == str(twin.id)
    assert b1["event_id"] == str(event.id)
    assert b1["deduplicated"] is False

    # Second click is idempotent (same ID, deduplicated=True)
    r_second = await api_client.get("/api/feedback", params={"token": valid_token})
    assert r_second.status_code == 200
    b2 = r_second.json()
    assert b2["id"] == b1["id"]
    assert b2["deduplicated"] is True

    # Tampered & Unicode tokens rejected with 400
    r_tampered = await api_client.get("/api/feedback", params={"token": f"{valid_token}tamper"})
    assert r_tampered.status_code == 400

    r_unicode = await api_client.get("/api/feedback", params={"token": "v1.café.sig"})
    assert r_unicode.status_code == 400

    # Expired token rejected with 400
    expired = sign_feedback_token(
        test_settings,
        rating="noise",
        twin_id=twin.id,
        expires_in_seconds=-30,
    )
    r_expired = await api_client.get("/api/feedback", params={"token": expired})
    assert r_expired.status_code == 400
    assert "expired" in r_expired.json()["detail"].lower()

    # POST /api/feedback via web UI submission
    r_post = await api_client.post(
        "/api/feedback",
        json={
            "rating": "critical_catch",
            "comment": "High-signal regulatory filing.",
            "channel": "web",
            "twin_id": str(twin.id),
            "event_id": str(event.id),
            "actor_label": "pm-reviewer",
        },
    )
    assert r_post.status_code == 200
    post_body = r_post.json()
    assert post_body["rating"] == "critical_catch"
    assert post_body["channel"] == "web"
    assert post_body["comment"] == "High-signal regulatory filing."

    # POST /api/feedback via signed token (idempotent with GET above)
    r_post_token = await api_client.post(
        "/api/feedback",
        json={"token": valid_token},
    )
    assert r_post_token.status_code == 200
    assert r_post_token.json()["deduplicated"] is True
    assert r_post_token.json()["id"] == b1["id"]


async def test_scheduled_jobs_auth_daily_digest_and_radar_refresh(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify job auth (401 unauth, 200 with X-Webhook-Secret or cookie) and job summaries."""
    # Seed active twin, breached hypothesis, recent alert, subscriptions, alt-data, and usage
    twin = Twin(
        slug="denver-infill-industrial",
        name="Denver Infill Logistics",
        asset_class="Industrial",
        market="Denver, CO",
        status="active",
        thesis_summary="Public freight and permit tracked infill thesis.",
    )
    db_session.add(twin)
    await db_session.flush()

    breached_hyp = Hypothesis(
        twin_id=twin.id,
        title="Submarket vacancy stays under 6%",
        category="leasing",
        current_prob=0.28,
        breach_threshold=0.40,
        direction="below",
        status="breached",
        evidence_summary="Two 400k SF speculative buildings delivered unleased.",
    )
    recent_event = Event(
        twin_id=twin.id,
        source="parallel_monitor",
        severity="alert",
        title="Speculative warehouse certificate of occupancy issued",
        summary="Public city building portal logged 410k SF CO.",
    )
    email_sub = Subscription(
        twin_id=twin.id,
        channel="email",
        target="committee@example.org",
        min_severity="watch",
        active=True,
    )
    teams_sub = Subscription(
        twin_id=twin.id,
        channel="teams",
        target="teams-ic-channel",
        min_severity="watch",
        active=True,
    )
    now = datetime.now(tz=UTC)
    fresh_snap = AltDataSnapshot(
        twin_id=twin.id,
        signal_type="building_permits",
        market="Denver, CO",
        metric_name="monthly_industrial_permits",
        metric_value=14.0,
        captured_at=now - timedelta(hours=2),
    )
    stale_snap = AltDataSnapshot(
        twin_id=twin.id,
        signal_type="sec_filings",
        market="US National",
        metric_name="reit_8k_mentions",
        metric_value=5.0,
        captured_at=now - timedelta(hours=48),
    )
    usage_row = ApiUsageLedger(
        service="parallel",
        endpoint="/v1/search",
        model_or_sku="search:fast",
        twin_id=twin.id,
        units=1.0,
        estimated_cost_usd=1.25,
        latency_ms=180,
        status_code=200,
        recorded_at=now - timedelta(hours=1),
    )
    db_session.add_all(
        [breached_hyp, recent_event, email_sub, teams_sub, fresh_snap, stale_snap, usage_row]
    )
    await db_session.commit()

    # 1. Unauthenticated requests rejected with 401
    assert (await api_client.post("/api/jobs/daily-digest")).status_code == 401
    assert (await api_client.post("/api/jobs/radar-refresh")).status_code == 401

    # Wrong secret rejected with 401
    assert (
        await api_client.post(
            "/api/jobs/daily-digest",
            headers={"X-Webhook-Secret": "invalid-secret"},
        )
    ).status_code == 401

    # 2. Authorized with X-Webhook-Secret -> daily-digest safe dry-run report
    secret_headers = {"X-Webhook-Secret": test_settings.webhook_secret}
    r_digest = await api_client.post("/api/jobs/daily-digest", headers=secret_headers)
    assert r_digest.status_code == 200
    d = r_digest.json()
    assert d["job_name"] == "daily_digest"
    assert d["status"] == "completed"
    assert d["dry_run"] is True
    assert d["active_twins_count"] == 1
    assert d["breached_hypotheses_count"] == 1
    assert d["recent_alerts_count"] == 1
    assert len(d["deliveries"]) == 2
    by_channel = {item["channel"]: item for item in d["deliveries"]}
    assert by_channel["email"]["mode"] == "dry_run"
    assert by_channel["email"]["delivered"] is False
    assert "Denver Infill Logistics" in by_channel["email"]["html_preview"]
    assert by_channel["teams"]["mode"] == "dry_run"
    assert by_channel["teams"]["card_payload"]["version"] == "1.4"

    # 3. Authorized with X-Webhook-Secret -> radar-refresh freshness & headroom report
    r_radar = await api_client.post("/api/jobs/radar-refresh", headers=secret_headers)
    assert r_radar.status_code == 200
    rr = r_radar.json()
    assert rr["job_name"] == "radar_refresh"
    assert rr["total_snapshots"] == 2
    assert rr["stale_signal_types"] == ["sec_filings"]
    assert rr["parallel_spend_24h_usd"] == pytest.approx(1.25)
    assert rr["parallel_daily_cap_usd"] == pytest.approx(10.0)
    assert rr["parallel_headroom_usd"] == pytest.approx(8.75)
    assert rr["can_run_refresh"] is True

    # 4. Authorized with unlocked shadowbook_access cookie
    unlock = await api_client.post(
        "/api/auth/unlock",
        json={"access_code": test_settings.app_access_code},
    )
    assert unlock.status_code == 200

    r_digest_cookie = await api_client.post("/api/jobs/daily-digest")
    assert r_digest_cookie.status_code == 200
    assert r_digest_cookie.json()["dry_run"] is True

    r_radar_cookie = await api_client.post("/api/jobs/radar-refresh")
    assert r_radar_cookie.status_code == 200
    assert r_radar_cookie.json()["can_run_refresh"] is True
