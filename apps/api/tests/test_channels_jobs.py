"""Tests for HMAC feedback signing, Graph Mail & Teams adapters, webhooks, and scheduled jobs."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import respx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from shadowbook.channels.graph_mail import (
    ATTACHMENT_REJECTION_MESSAGE,
    GraphMailAdapter,
    check_inbound_mail_attachments,
)
from shadowbook.channels.signing import (
    InvalidFeedbackTokenError,
    build_feedback_url,
    feedback_token_fingerprint,
    sign_feedback_token,
    verify_feedback_token,
)
from shadowbook.channels.teams import TeamsAdapter, _is_valid_webhook_url, build_alert_card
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
from shadowbook.telemetry import _redact_sensitive_attributes


def test_hmac_feedback_token_signing_verification_and_url(test_settings: Settings) -> None:
    """Verify HMAC token roundtrip, recipient claim, tamper/expiry rejection, and URL builder."""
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
        recipient="Analyst@Example.org",
    )
    verified = verify_feedback_token(test_settings, token)
    assert verified.rating == "critical_catch"
    assert verified.channel == "teams"
    assert verified.twin_id == twin_id
    assert verified.event_id == event_id
    assert verified.agent_run_id == run_id
    assert verified.recipient == "analyst@example.org"

    # Distinct recipients produce distinct tokens and fingerprints
    now = datetime(2026, 3, 15, 12, 0, tzinfo=UTC)
    tok_alice = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin_id,
        event_id=event_id,
        channel="email",
        recipient="alice@example.org",
        now=now,
    )
    tok_bob = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin_id,
        event_id=event_id,
        channel="email",
        recipient="bob@example.org",
        now=now,
    )
    assert tok_alice != tok_bob
    assert feedback_token_fingerprint(tok_alice) != feedback_token_fingerprint(tok_bob)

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

    # Helper URL builder anchors on public_web_url and embeds recipient
    url = build_feedback_url(
        test_settings,
        rating="useful",
        twin_id=twin_id,
        channel="email",
        recipient="ic@example.org",
    )
    parsed = urlparse(url)
    assert url.startswith(f"{test_settings.public_web_url.rstrip('/')}/api/feedback?")
    query_token = parse_qs(parsed.query)["token"][0]
    decoded = verify_feedback_token(test_settings, query_token)
    assert decoded.twin_id == twin_id
    assert decoded.recipient == "ic@example.org"


def test_check_inbound_mail_attachments_helper() -> None:
    """Verify recursive, case-insensitive, numeric-string, and inline-body attachment detection."""
    assert check_inbound_mail_attachments({"hasAttachments": True}) is True
    assert check_inbound_mail_attachments({"HasAttachments": True}) is True
    assert check_inbound_mail_attachments({"has_attachments": True}) is True
    assert check_inbound_mail_attachments({"attachments": [{"name": "rent_roll.xlsx"}]}) is True
    assert check_inbound_mail_attachments({"attachmentCount": 1}) is True
    assert check_inbound_mail_attachments({"attachmentCount": "1"}) is True
    assert check_inbound_mail_attachments({"attachmentCount": "0"}) is False
    assert check_inbound_mail_attachments({"message": {"hasAttachments": True}}) is True
    assert (
        check_inbound_mail_attachments(
            {"value": [{"id": "m1", "resourceData": {"HasAttachments": True}}]}
        )
        is True
    )
    assert (
        check_inbound_mail_attachments(
            {"value": [{"id": "m2", "items": [{"contentBytes": "JVBERi0xLjQK"}]}]}
        )
        is True
    )
    assert check_inbound_mail_attachments({"mimeContent": "MIME-Version: 1.0"}) is True
    assert check_inbound_mail_attachments({"rawMime": "base64-encoded-mime"}) is True
    assert check_inbound_mail_attachments({"files": [{"filename": "om.pdf"}]}) is True
    assert (
        check_inbound_mail_attachments(
            {"body_text": "Content-Disposition: attachment; filename=om.pdf"}
        )
        is True
    )
    assert (
        check_inbound_mail_attachments(
            {"body_html": "<a href='data:application/pdf;base64,JVBERi0='>PDF</a>"}
        )
        is True
    )
    assert (
        check_inbound_mail_attachments(
            {"bodyPreview": "Inline payload data:image/png;base64,iVBORw0KGgo="}
        )
        is True
    )

    # Excessively deep nesting fails closed
    deep: dict[str, object] = {"leaf": "ok"}
    for _ in range(15):
        deep = {"nested": deep}
    assert check_inbound_mail_attachments(deep) is True

    # Clean public payload passes
    assert (
        check_inbound_mail_attachments(
            {
                "has_attachments": False,
                "attachments": [],
                "attachmentCount": "0",
                "subject": "Public link",
                "body_text": "See https://phoenix.gov/public/zoning-docket",
            }
        )
        is False
    )


def test_telemetry_redacts_token_and_payload_on_sensitive_paths() -> None:
    """Verify _redact_sensitive_attributes strips token and payload on feedback and Teams routes."""
    for path in ("/api/feedback", "/api/feedback/confirm", "/api/webhooks/teams"):
        scope = {
            "type": "http",
            "method": "POST",
            "path": path,
            "headers": [],
            "query_string": b"token=secret-tok",
        }
        req = Request(scope)
        attrs = {
            "values": {
                "token": "v1.secret.sig",
                "payload": {"token": "v1.secret.sig", "comment": "note"},
                "safe_key": "keep-me",
            }
        }
        redacted = _redact_sensitive_attributes(req, attrs)
        assert "token" not in redacted["values"]
        assert "payload" not in redacted["values"]
        assert redacted["values"]["safe_key"] == "keep-me"

    # Non-sensitive path leaves attributes unchanged
    public_scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/health",
        "headers": [],
        "query_string": b"",
    }
    public_attrs = {"values": {"token": "not-sensitive", "payload": {"ok": True}}}
    assert _redact_sensitive_attributes(Request(public_scope), public_attrs) == public_attrs


async def test_graph_mail_webhook_rejects_attachments_hard_invariant(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Reject inbound emails with attachments across flat, Graph value[], string counts, MIME."""
    headers = {"X-Webhook-Secret": test_settings.webhook_secret}

    rejected_payloads = [
        {
            "external_id": "msg-attach-flag-1",
            "subject": "Quarterly filing",
            "body_text": "See attached file",
            "has_attachments": True,
        },
        {
            "id": "msg-attach-camel-2",
            "subject": "Broker email",
            "bodyPreview": "Attachment included",
            "hasAttachments": True,
        },
        {
            "external_id": "msg-attach-list-3",
            "subject": "Permit packet",
            "body_text": "Packet enclosed",
            "has_attachments": False,
            "attachments": [{"name": "packet.pdf", "contentType": "application/pdf"}],
        },
        {
            "external_id": "msg-attach-graph-array-4",
            "subject": "Graph notification batch",
            "body_text": "Notification wrapper",
            "value": [{"id": "inner-1", "HasAttachments": True}],
        },
        {
            "external_id": "msg-attach-str-count-5",
            "subject": "String count attachment",
            "body_text": "Count sent as string",
            "attachmentCount": "1",
        },
        {
            "external_id": "msg-attach-content-bytes-6",
            "subject": "Raw content bytes",
            "body_text": "Raw bytes field",
            "contentBytes": "JVBERi0xLjQK",
        },
        {
            "external_id": "msg-attach-mime-header-7",
            "subject": "Inline disposition",
            "body_text": "Content-Disposition: attachment; filename=rent_roll.pdf",
        },
        {
            "external_id": "msg-attach-data-uri-8",
            "subject": "Inline base64 HTML",
            "body_text": "Safe text",
            "body_html": "<embed src='data:application/pdf;base64,JVBERi0xLjQK'/>",
        },
    ]

    for payload in rejected_payloads:
        resp = await api_client.post("/api/webhooks/graph-mail", headers=headers, json=payload)
        assert resp.status_code == 400
        assert resp.json()["detail"] == ATTACHMENT_REJECTION_MESSAGE

    # Verify zero events were persisted
    event_count = await db_session.scalar(
        select(func.count(Event.id)).where(Event.source == "graph_mail")
    )
    assert event_count == 0


async def test_graph_mail_webhook_ingestion_dedup_auth_and_utc_normalization(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Graph Mail webhook enforces strict HMAC signature, normalizes UTC, and deduplicates."""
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
        "receivedDateTime": "2026-03-15T14:30:00-05:00",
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

    # Raw static secret passed in X-Shadowbook-Signature MUST be rejected (strict HMAC only)
    r_raw_in_sig = await api_client.post(
        "/api/webhooks/graph-mail",
        headers={"X-Shadowbook-Signature": test_settings.webhook_secret},
        json=payload,
    )
    assert r_raw_in_sig.status_code == 401

    # Valid UPPERCASE hex HMAC X-Shadowbook-Signature header -> 200
    raw_body = json.dumps(payload).encode("utf-8")
    sig_upper = (
        hmac.new(
            test_settings.webhook_secret.encode("utf-8"),
            raw_body,
            hashlib.sha256,
        )
        .hexdigest()
        .upper()
    )
    r_ok = await api_client.post(
        "/api/webhooks/graph-mail",
        content=raw_body,
        headers={
            "Content-Type": "application/json",
            "X-Shadowbook-Signature": f"sha256={sig_upper}",
        },
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["accepted"] is True
    assert body["deduplicated"] is False
    assert body["external_id"] == "graph-msg-9001"
    assert body["twin_id"] == str(twin.id)

    # Verify stored Event row, extracted public citation, and UTC-normalized timestamp
    saved = await db_session.get(Event, uuid.UUID(body["event_id"]))
    assert saved is not None
    assert saved.source == "graph_mail"
    assert saved.raw_payload["has_attachments"] is False
    assert any(c["url"] == "https://phoenix.gov/minutes/2025-substation" for c in saved.citations)
    expected_utc = datetime(2026, 3, 15, 19, 30, 0, tzinfo=UTC)
    saved_utc = (
        saved.occurred_at.replace(tzinfo=UTC)
        if saved.occurred_at.tzinfo is None
        else saved.occurred_at.astimezone(UTC)
    )
    assert saved_utc == expected_utc

    # Duplicate external_id via X-Webhook-Secret -> deduplicated=True, same event_id, single row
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
async def test_graph_mail_adapter_dry_run_live_and_per_recipient_tokens(
    test_settings: Settings,
) -> None:
    """GraphMailAdapter dry-runs when unconfigured and mints per-recipient tokens in live mode."""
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

    # 2. Live mode with multiple recipients sends per-recipient personalized messages/tokens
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
            to_recipients=["alice@example.org", "bob@example.org"],
            subject="Daily Digest Live",
            items=[item],
            active_twins_count=3,
            breached_hypotheses_count=1,
            recent_alerts_count=2,
        )

    assert token_route.call_count == 1
    assert send_route.call_count == 2
    assert live_res.mode == "live"
    assert live_res.delivered is True
    assert live_res.status_code == 202

    # Extract tokens from each recipient's HTML email and assert distinct recipient claims
    sent_recipients: list[str] = []
    sent_tokens: list[str] = []
    for call in send_route.calls:
        body = json.loads(call.request.content.decode("utf-8"))
        to_list = body["message"]["toRecipients"]
        assert len(to_list) == 1
        recipient_addr = to_list[0]["emailAddress"]["address"]
        sent_recipients.append(recipient_addr)
        html_content = body["message"]["body"]["content"]
        tokens = re.findall(r"/api/feedback\?token=([^'\"&\s]+)", html_content)
        assert len(tokens) == 3
        verified = verify_feedback_token(live_settings, tokens[0])
        assert verified.recipient == recipient_addr
        sent_tokens.append(tokens[0])

    assert sent_recipients == ["alice@example.org", "bob@example.org"]
    assert sent_tokens[0] != sent_tokens[1]


@respx.mock
async def test_teams_adapter_card_generation_ssrf_allowlist_and_redaction(
    test_settings: Settings,
) -> None:
    """TeamsAdapter enforces strict Microsoft host allowlist, no redirects, and target redaction."""
    twin_id = uuid.uuid4()
    event_id = uuid.uuid4()

    # Validate strict allowlist rules
    assert _is_valid_webhook_url("https://tenant.webhook.office.com/webhookb2/test") is True
    assert _is_valid_webhook_url("https://tenant.webhook.office.com:443/webhookb2/test") is True
    assert _is_valid_webhook_url("https://tenant.office365.com/webhook/test") is True
    assert _is_valid_webhook_url("https://prod-01.westus.logic.azure.com/workflows/abc") is True
    assert _is_valid_webhook_url("https://default.environment.api.powerplatform.com/invoke") is True

    # Reject non-allowlisted hosts, non-HTTPS, userinfo, and non-443 ports
    for bad_url in [
        "https://evil.example.com/webhook",
        "https://outlook.office.com/webhook/test",
        "http://tenant.webhook.office.com/webhookb2/test",
        "https://user:pass@tenant.webhook.office.com/webhookb2/test",
        "https://tenant.webhook.office.com:8443/webhookb2/test",
        "https://169.254.169.254/latest/meta-data",
        "https://webhook.office.com/webhookb2/bare-domain",
    ]:
        assert _is_valid_webhook_url(bad_url) is False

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

    # Dry-run mode when TEAMS_WEBHOOK_URL is unset (zero external calls, redacted target)
    async with TeamsAdapter(test_settings) as dry_teams:
        assert dry_teams.is_configured is False
        assert dry_teams._http.follow_redirects is False
        dry_res = await dry_teams.send_alert_card(
            twin_name="Sunbelt Multifamily Twin",
            severity="alert",
            summary="Dry-run test summary.",
            twin_id=twin_id,
            event_id=event_id,
            webhook_url="https://tenant.webhook.office.com/webhookb2/top-secret-path?sig=123",
        )
    assert dry_res.channel == "teams"
    assert dry_res.mode == "dry_run"
    assert dry_res.delivered is False
    assert dry_res.target == "tenant.webhook.office.com"
    assert "top-secret-path" not in dry_res.target
    assert dry_res.card_payload is not None
    assert dry_res.card_payload["version"] == "1.4"

    # Live mode with allowlisted Microsoft Teams webhook URL
    webhook_url = "https://tenant.webhook.office.com/webhookb2/test-channel-secret"
    live_settings = test_settings.model_copy(update={"teams_webhook_url": webhook_url})
    hook_route = respx.post(webhook_url).mock(return_value=httpx.Response(200, text="1"))

    async with TeamsAdapter(live_settings) as live_teams:
        assert live_teams.is_configured is True
        assert live_teams._http.follow_redirects is False

        # Explicitly supplying a non-allowlisted webhook_url MUST raise ValueError (no fallback!)
        with pytest.raises(ValueError, match="Invalid Teams webhook URL"):
            await live_teams.send_alert_card(
                twin_name="Sunbelt Multifamily Twin",
                severity="critical",
                summary="SSRF attempt.",
                webhook_url="https://attacker.example.com/steal-card",
            )
        assert hook_route.call_count == 0

        # Valid default webhook delivers and redacts raw secret path from DeliveryResult.target
        live_res = await live_teams.send_alert_card(
            twin_name="Sunbelt Multifamily Twin",
            severity="critical",
            summary="Live Teams alert delivery.",
            twin_id=twin_id,
            event_id=event_id,
        )

    assert hook_route.call_count == 1
    sent_json = json.loads(hook_route.calls.last.request.content.decode("utf-8"))
    assert sent_json["type"] == "message"
    assert sent_json["attachments"][0]["contentType"] == "application/vnd.microsoft.card.adaptive"
    assert sent_json["attachments"][0]["content"]["version"] == "1.4"
    assert live_res.mode == "live"
    assert live_res.delivered is True
    assert live_res.status_code == 200
    assert live_res.target == "tenant.webhook.office.com"
    assert "test-channel-secret" not in live_res.target


async def test_teams_webhook_feedback_cross_channel_replay_and_alert_note(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """POST /api/webhooks/teams blocks cross-channel token replay and handles feedback/notes."""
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

    # Email-signed token replayed to Teams webhook -> 400 (cross-channel replay blocked)
    email_token = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin.id,
        channel="email",
    )
    r_replay = await api_client.post(
        "/api/webhooks/teams",
        headers=headers,
        json={"action_type": "feedback", "token": email_token},
    )
    assert r_replay.status_code == 400
    assert "channel" in r_replay.json()["detail"].lower()

    # Teams-signed token accepted idempotently on Teams webhook
    teams_token = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin.id,
        channel="teams",
    )
    r_teams_tok = await api_client.post(
        "/api/webhooks/teams",
        headers=headers,
        json={"action_type": "feedback", "token": teams_token},
    )
    assert r_teams_tok.status_code == 200
    assert r_teams_tok.json()["deduplicated"] is False

    # Direct feedback action -> inserts Feedback row with channel="teams"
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


async def test_feedback_safe_links_get_post_confirm_and_auth_enforcement(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify Safe Links read-only GET, POST token persistence, form confirm, and web UI auth."""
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
        recipient="alice@example.org",
    )

    # 1. GET /api/feedback (HTML default) is strictly READ-ONLY (Safe Links safe!)
    r_get_html = await api_client.get("/api/feedback", params={"token": valid_token})
    assert r_get_html.status_code == 200
    assert "text/html" in r_get_html.headers["content-type"]
    assert "/api/feedback/confirm" in r_get_html.text
    html_lower = r_get_html.text.lower()
    assert "method='post'" in html_lower or 'method="post"' in html_lower

    # 2. GET /api/feedback with Accept: application/json returns read-only preview
    r_get_json = await api_client.get(
        "/api/feedback",
        params={"token": valid_token},
        headers={"Accept": "application/json"},
    )
    assert r_get_json.status_code == 200
    preview = r_get_json.json()
    assert preview["valid"] is True
    assert preview["requires_confirmation"] is True
    assert preview["rating"] == "useful"
    assert preview["channel"] == "email"
    assert preview["recipient"] == "alice@example.org"
    assert preview["already_recorded"] is False

    # Verify ZERO rows were written to DB by GET requests
    fb_count_after_get = await db_session.scalar(select(func.count(Feedback.id)))
    assert fb_count_after_get == 0

    # 3. Tampered, Unicode, and expired tokens rejected with 400 on GET
    assert (
        await api_client.get("/api/feedback", params={"token": f"{valid_token}tamper"})
    ).status_code == 400
    r_unicode = await api_client.get("/api/feedback", params={"token": "v1.café.sig"})
    assert r_unicode.status_code == 400
    expired = sign_feedback_token(
        test_settings,
        rating="noise",
        twin_id=twin.id,
        expires_in_seconds=-30,
    )
    r_expired = await api_client.get("/api/feedback", params={"token": expired})
    assert r_expired.status_code == 400
    assert "expired" in r_expired.json()["detail"].lower()

    # 4. POST /api/feedback with explicit mismatched channel rejected (cross-channel replay)
    r_cross = await api_client.post(
        "/api/feedback",
        json={"token": valid_token, "channel": "teams"},
    )
    assert r_cross.status_code == 400

    # 5. POST /api/feedback with signed token persists idempotently (works without cookie)
    r_post_first = await api_client.post("/api/feedback", json={"token": valid_token})
    assert r_post_first.status_code == 200
    b1 = r_post_first.json()
    assert b1["rating"] == "useful"
    assert b1["channel"] == "email"
    assert b1["twin_id"] == str(twin.id)
    assert b1["event_id"] == str(event.id)
    assert b1["deduplicated"] is False

    r_post_second = await api_client.post("/api/feedback", json={"token": valid_token})
    assert r_post_second.status_code == 200
    b2 = r_post_second.json()
    assert b2["id"] == b1["id"]
    assert b2["deduplicated"] is True

    # 6. POST /api/feedback/confirm via zero-JS HTML form submission (x-www-form-urlencoded)
    bob_token = sign_feedback_token(
        test_settings,
        rating="useful",
        twin_id=twin.id,
        event_id=event.id,
        channel="email",
        recipient="bob@example.org",
    )
    r_form = await api_client.post(
        "/api/feedback/confirm",
        data={"token": bob_token},
        headers={"Accept": "text/html"},
    )
    assert r_form.status_code == 200
    assert "text/html" in r_form.headers["content-type"]
    assert "Feedback recorded" in r_form.text

    # Re-submitting Bob's token with Accept: application/json confirms idempotency & no collision
    r_form_dup = await api_client.post(
        "/api/feedback/confirm",
        data={"token": bob_token},
        headers={"Accept": "application/json"},
    )
    assert r_form_dup.status_code == 200
    bob_body = r_form_dup.json()
    assert bob_body["deduplicated"] is True
    assert bob_body["id"] != b1["id"]  # Alice and Bob did not collide!

    # 7. Unauthenticated POST /api/feedback without token -> 401
    r_unauth_direct = await api_client.post(
        "/api/feedback",
        json={
            "rating": "critical_catch",
            "comment": "Should be blocked while locked.",
            "twin_id": str(twin.id),
        },
    )
    assert r_unauth_direct.status_code == 401

    # Unlock cookie for direct web UI feedback submission
    unlock = await api_client.post(
        "/api/auth/unlock",
        json={"access_code": test_settings.app_access_code},
    )
    assert unlock.status_code == 200

    # Non-canonical rating -> 400
    r_bad_rating = await api_client.post(
        "/api/feedback",
        json={"rating": "totally_bogus", "twin_id": str(twin.id)},
    )
    assert r_bad_rating.status_code == 400

    # Reserved actor_label prefix "token:" -> 400
    r_spoof_actor = await api_client.post(
        "/api/feedback",
        json={
            "rating": "useful",
            "twin_id": str(twin.id),
            "actor_label": "token:spoofed-fingerprint",
        },
    )
    assert r_spoof_actor.status_code == 400

    # Valid unlocked direct submission forces channel="web" regardless of requested channel
    r_post_direct = await api_client.post(
        "/api/feedback",
        json={
            "rating": "critical_catch",
            "comment": "High-signal regulatory filing.",
            "channel": "email",
            "twin_id": str(twin.id),
            "event_id": str(event.id),
            "actor_label": "pm-reviewer",
        },
    )
    assert r_post_direct.status_code == 200
    post_body = r_post_direct.json()
    assert post_body["rating"] == "critical_catch"
    assert post_body["channel"] == "web"
    assert post_body["comment"] == "High-signal regulatory filing."


async def test_scheduled_jobs_auth_daily_digest_and_radar_refresh(
    api_client: httpx.AsyncClient,
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """Verify job auth, redacted targets, canonical 5 signal tracks, and dry-run summaries."""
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
        target="https://tenant.webhook.office.com/webhookb2/super-secret-path?sig=secret-query",
        min_severity="watch",
        active=True,
    )
    now = datetime.now(tz=UTC)
    fresh_snap = AltDataSnapshot(
        twin_id=twin.id,
        signal_type="permits",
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

    # 2. Authorized with X-Webhook-Secret -> daily-digest safe dry-run with redacted Teams target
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
    assert by_channel["teams"]["target"] == f"teams-subscription:{teams_sub.id}"
    assert "super-secret-path" not in r_digest.text
    assert "secret-query" not in r_digest.text
    assert by_channel["teams"]["card_payload"]["version"] == "1.4"

    # 3. Authorized with X-Webhook-Secret -> radar-refresh emits all 5 canonical signal tracks
    r_radar = await api_client.post("/api/jobs/radar-refresh", headers=secret_headers)
    assert r_radar.status_code == 200
    rr = r_radar.json()
    assert rr["job_name"] == "radar_refresh"
    assert rr["total_snapshots"] == 2
    assert [item["signal_type"] for item in rr["signal_freshness"]] == [
        "permits",
        "zoning",
        "sec_filings",
        "hiring_velocity",
        "cmbs_distress",
    ]
    freshness_by_type = {item["signal_type"]: item for item in rr["signal_freshness"]}
    assert freshness_by_type["permits"]["snapshot_count"] == 1
    assert freshness_by_type["permits"]["is_stale"] is False
    assert freshness_by_type["sec_filings"]["snapshot_count"] == 1
    assert freshness_by_type["sec_filings"]["is_stale"] is True
    for unpopulated in ("zoning", "hiring_velocity", "cmbs_distress"):
        assert freshness_by_type[unpopulated]["snapshot_count"] == 0
        assert freshness_by_type[unpopulated]["latest_captured_at"] is None
        assert freshness_by_type[unpopulated]["is_stale"] is True
    assert rr["stale_signal_types"] == [
        "zoning",
        "sec_filings",
        "hiring_velocity",
        "cmbs_distress",
    ]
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


@respx.mock
async def test_daily_digest_isolates_invalid_teams_subscription_and_redacts_targets(
    db_session: AsyncSession,
    test_settings: Settings,
) -> None:
    """One invalid Teams subscription records a failed delivery instead of crashing with 500."""
    from shadowbook.config import get_settings
    from shadowbook.db.session import get_db
    from shadowbook.main import create_app

    valid_hook = "https://tenant.webhook.office.com/webhookb2/live-secret-guid"
    bad_hook = "https://evil.example.com/ssrf-secret-path?token=leaked"
    live_settings = test_settings.model_copy(update={"teams_webhook_url": valid_hook})

    bad_sub = Subscription(
        channel="teams",
        target=bad_hook,
        min_severity="watch",
        active=True,
    )
    good_sub = Subscription(
        channel="teams",
        target=valid_hook,
        min_severity="watch",
        active=True,
    )
    db_session.add_all([bad_sub, good_sub])
    await db_session.commit()

    hook_route = respx.post(valid_hook).mock(return_value=httpx.Response(200, text="1"))

    app = create_app(enable_telemetry=False)

    async def _override_db():
        yield db_session

    app.dependency_overrides[get_db] = _override_db
    app.dependency_overrides[get_settings] = lambda: live_settings

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        resp = await client.post(
            "/api/jobs/daily-digest",
            headers={"X-Webhook-Secret": live_settings.webhook_secret},
        )

    assert resp.status_code == 200
    assert hook_route.call_count == 1
    body = resp.json()
    teams_deliveries = [d for d in body["deliveries"] if d["channel"] == "teams"]
    assert len(teams_deliveries) == 2

    by_target = {d["target"]: d for d in teams_deliveries}
    assert by_target[f"teams-subscription:{bad_sub.id}"]["delivered"] is False
    assert "ValueError" in by_target[f"teams-subscription:{bad_sub.id}"]["detail"]
    assert by_target[f"teams-subscription:{good_sub.id}"]["delivered"] is True

    # Ensure no raw webhook URL secrets appear anywhere in the serialized response
    assert "live-secret-guid" not in resp.text
    assert "ssrf-secret-path" not in resp.text
    assert "token=leaked" not in resp.text


async def test_radar_refresh_reports_all_canonical_tracks_when_empty(
    api_client: httpx.AsyncClient,
    test_settings: Settings,
) -> None:
    """Empty alt_data_snapshots table still reports all 5 canonical tracks as stale."""
    resp = await api_client.post(
        "/api/jobs/radar-refresh",
        headers={"X-Webhook-Secret": test_settings.webhook_secret},
    )
    assert resp.status_code == 200
    rr = resp.json()
    assert rr["total_snapshots"] == 0
    assert rr["stale_signal_types"] == [
        "permits",
        "zoning",
        "sec_filings",
        "hiring_velocity",
        "cmbs_distress",
    ]
    assert len(rr["signal_freshness"]) == 5
    for item in rr["signal_freshness"]:
        assert item["snapshot_count"] == 0
        assert item["latest_captured_at"] is None
        assert item["is_stale"] is True
