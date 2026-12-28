"""Webhook ingestion routes (Graph Mail, Teams) and HMAC calibration feedback endpoints."""

from __future__ import annotations

import hashlib
import hmac
import html
import json
import re
import uuid
from datetime import UTC
from typing import Any
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import HTMLResponse, JSONResponse
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.api.auth import is_request_unlocked
from shadowbook.channels.graph_mail import (
    ATTACHMENT_REJECTION_MESSAGE,
    check_inbound_mail_attachments,
)
from shadowbook.channels.signing import (
    InvalidFeedbackTokenError,
    feedback_token_fingerprint,
    verify_feedback_token,
)
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import utcnow
from shadowbook.db.models import AgentRun, Event, Feedback, Twin
from shadowbook.db.session import get_db
from shadowbook.schemas.channels import (
    FeedbackConfirmationPreview,
    FeedbackCreateRequest,
    FeedbackResponse,
    GraphMailWebhookRequest,
    GraphMailWebhookResponse,
    TeamsWebhookRequest,
    TeamsWebhookResponse,
)

router = APIRouter(tags=["channels"])

_URL_PATTERN = re.compile(r"https?://[^\s<>\"'\)\]]+", re.IGNORECASE)
CANONICAL_FEEDBACK_RATINGS = frozenset({"useful", "critical_catch", "noise", "inaccurate"})


def _prefers_json(request: Request) -> bool:
    """Return True when the caller explicitly requests JSON over HTML."""
    accept = request.headers.get("accept", "").lower()
    if "application/json" not in accept:
        return False
    if "text/html" not in accept:
        return True
    return accept.find("application/json") < accept.find("text/html")


def _render_feedback_confirm_html(
    *,
    token: str,
    preview: FeedbackConfirmationPreview,
) -> str:
    """Render a zero-JS institutional confirmation page (protects against Safe Links GETs)."""
    escaped_token = html.escape(token, quote=True)
    escaped_rating = html.escape(preview.rating.replace("_", " ").title(), quote=True)
    escaped_channel = html.escape(preview.channel.upper(), quote=True)
    status_note = (
        "<p style='color:#166534;font-size:13px;'>"
        "This feedback has already been recorded. Submitting again is safe and idempotent."
        "</p>"
        if preview.already_recorded
        else "<p style='color:#52525b;font-size:13px;'>"
        "Click below to record your calibration feedback. "
        "GET requests never mutate state to protect against email link scanners."
        "</p>"
    )
    return (
        "<!doctype html><html><head><meta charset='utf-8'/>"
        "<title>Confirm Shadowbook Feedback</title></head>"
        "<body style='font-family:Inter,system-ui,sans-serif;color:#18181b;"
        "max-width:520px;margin:48px auto;padding:0 16px;'>"
        "<div style='border:1px solid #d4d4d8;border-radius:8px;padding:24px;'>"
        "<div style='font-size:11px;font-weight:600;color:#71717a;letter-spacing:0.06em;'>"
        "SHADOWBOOK CALIBRATION FEEDBACK"
        "</div>"
        f"<h1 style='font-size:20px;margin:8px 0 12px 0;'>Confirm Rating: {escaped_rating}</h1>"
        f"<p style='font-size:13px;color:#3f3f46;'>Channel: <strong>{escaped_channel}</strong></p>"
        f"{status_note}"
        "<form method='post' action='/api/feedback/confirm' style='margin-top:16px;'>"
        f"<input type='hidden' name='token' value='{escaped_token}'/>"
        "<button type='submit' style='background:#18181b;color:#ffffff;border:none;"
        "border-radius:6px;padding:10px 18px;font-size:14px;font-weight:600;cursor:pointer;'>"
        "Confirm Feedback"
        "</button>"
        "</form>"
        "</div></body></html>"
    )


def _render_feedback_receipt_html(result: FeedbackResponse) -> str:
    """Render a minimal institutional receipt after browser form confirmation."""
    escaped_rating = html.escape(result.rating.replace("_", " ").title(), quote=True)
    escaped_message = html.escape(result.message, quote=True)
    return (
        "<!doctype html><html><head><meta charset='utf-8'/>"
        "<title>Shadowbook Feedback Recorded</title></head>"
        "<body style='font-family:Inter,system-ui,sans-serif;color:#18181b;"
        "max-width:520px;margin:48px auto;padding:0 16px;'>"
        "<div style='border:1px solid #d4d4d8;border-radius:8px;padding:24px;'>"
        "<div style='font-size:11px;font-weight:600;color:#71717a;letter-spacing:0.06em;'>"
        "SHADOWBOOK CALIBRATION FEEDBACK"
        "</div>"
        f"<h1 style='font-size:20px;margin:8px 0 8px 0;'>{escaped_message}</h1>"
        f"<p style='font-size:13px;color:#3f3f46;'>Rating: <strong>{escaped_rating}</strong></p>"
        "</div></body></html>"
    )


async def require_webhook_secret(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> None:
    """Validate X-Webhook-Secret or HMAC-SHA256 X-Shadowbook-Signature when configured."""
    expected_secret = settings.webhook_secret.strip()
    if not expected_secret:
        if settings.is_production:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Webhook authentication is not configured in production.",
            )
        return

    expected_bytes = expected_secret.encode("utf-8")

    direct_secret = request.headers.get("x-webhook-secret")
    if direct_secret and hmac.compare_digest(direct_secret.strip().encode("utf-8"), expected_bytes):
        return

    signature_header = request.headers.get("x-shadowbook-signature")
    if signature_header:
        raw_body = await request.body()
        expected_hmac = hmac.new(expected_bytes, raw_body, hashlib.sha256).hexdigest()
        candidate_sig = signature_header.strip()
        if candidate_sig.lower().startswith("sha256="):
            candidate_sig = candidate_sig[7:].strip()
        if hmac.compare_digest(
            candidate_sig.lower().encode("utf-8"),
            expected_hmac.encode("utf-8"),
        ):
            return

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing webhook secret or signature.",
    )


def _extract_sender_address(raw_sender: str | dict[str, Any] | None) -> str | None:
    if raw_sender is None:
        return None
    if isinstance(raw_sender, str):
        cleaned = raw_sender.strip()
        return cleaned or None
    email_obj = raw_sender.get("emailAddress")
    if isinstance(email_obj, dict):
        address = email_obj.get("address")
        if isinstance(address, str) and address.strip():
            return address.strip()
    address = raw_sender.get("address")
    if isinstance(address, str) and address.strip():
        return address.strip()
    return None


def _extract_citations(
    explicit_urls: list[str],
    text: str,
    *,
    source: str,
) -> list[dict[str, Any]]:
    seen: set[str] = set()
    citations: list[dict[str, Any]] = []
    candidates = [*explicit_urls, *_URL_PATTERN.findall(text or "")]
    for raw_url in candidates:
        cleaned = raw_url.strip().rstrip(".,;:")
        if not cleaned or cleaned in seen:
            continue
        if not cleaned.lower().startswith(("http://", "https://")):
            continue
        seen.add(cleaned)
        citations.append(
            {
                "url": cleaned,
                "title": "Referenced public URL",
                "source": source,
            }
        )
    return citations


async def _resolve_twin_id(
    db: AsyncSession,
    *,
    twin_id: uuid.UUID | None,
    twin_slug: str | None,
) -> uuid.UUID | None:
    if twin_id is not None:
        twin = await db.get(Twin, twin_id)
        if twin is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Twin '{twin_id}' not found.",
            )
        return twin.id
    if twin_slug and twin_slug.strip():
        stmt = select(Twin.id).where(Twin.slug == twin_slug.strip())
        resolved = await db.scalar(stmt)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Twin '{twin_slug.strip()}' not found.",
            )
        return resolved
    return None


async def _validate_strict_feedback_refs(
    db: AsyncSession,
    *,
    twin_id: uuid.UUID | None,
    event_id: uuid.UUID | None,
    agent_run_id: uuid.UUID | None,
) -> None:
    if twin_id is not None and await db.get(Twin, twin_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Twin '{twin_id}' not found.",
        )
    if event_id is not None and await db.get(Event, event_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Event '{event_id}' not found.",
        )
    if agent_run_id is not None and await db.get(AgentRun, agent_run_id) is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Agent run '{agent_run_id}' not found.",
        )


async def _resolve_existing_feedback_refs(
    db: AsyncSession,
    *,
    twin_id: uuid.UUID | None,
    event_id: uuid.UUID | None,
    agent_run_id: uuid.UUID | None,
) -> tuple[uuid.UUID | None, uuid.UUID | None, uuid.UUID | None]:
    """Keep valid FK references for signed links while nulling out deleted targets."""
    resolved_twin = twin_id if (twin_id is not None and await db.get(Twin, twin_id)) else None
    resolved_event = event_id if (event_id is not None and await db.get(Event, event_id)) else None
    resolved_run = (
        agent_run_id
        if (agent_run_id is not None and await db.get(AgentRun, agent_run_id))
        else None
    )
    return resolved_twin, resolved_event, resolved_run


async def _persist_token_feedback(
    db: AsyncSession,
    settings: Settings,
    *,
    token: str,
    comment: str | None = None,
    channel_override: str | None = None,
) -> FeedbackResponse:
    """Verify a signed HMAC feedback token and persist the Feedback row idempotently."""
    try:
        verified = verify_feedback_token(settings, token)
    except InvalidFeedbackTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    if channel_override is not None:
        normalized_override = channel_override.strip().lower()
        if normalized_override != verified.channel:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Feedback token channel '{verified.channel}' does not match "
                    f"requested channel '{normalized_override}'."
                ),
            )

    fingerprint = feedback_token_fingerprint(token)
    channel = verified.channel

    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        lock_digest = hashlib.sha256(fingerprint.encode("utf-8")).digest()
        lock_key = int.from_bytes(lock_digest[:8], "big") & ((1 << 63) - 1)
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock_key})

    existing = await db.scalar(select(Feedback).where(Feedback.actor_label == fingerprint))
    if existing is not None:
        return FeedbackResponse(
            id=existing.id,
            twin_id=existing.twin_id,
            event_id=existing.event_id,
            agent_run_id=existing.agent_run_id,
            rating=existing.rating,
            comment=existing.comment,
            channel=existing.channel,
            actor_label=existing.actor_label,
            deduplicated=True,
            message="Feedback already recorded.",
            created_at=existing.created_at,
        )

    twin_id, event_id, agent_run_id = await _resolve_existing_feedback_refs(
        db,
        twin_id=verified.twin_id,
        event_id=verified.event_id,
        agent_run_id=verified.agent_run_id,
    )
    fb = Feedback(
        twin_id=twin_id,
        event_id=event_id,
        agent_run_id=agent_run_id,
        rating=verified.rating,
        comment=comment.strip() if comment and comment.strip() else None,
        channel=channel,
        actor_label=fingerprint,
    )
    db.add(fb)
    await db.commit()
    await db.refresh(fb)

    return FeedbackResponse(
        id=fb.id,
        twin_id=fb.twin_id,
        event_id=fb.event_id,
        agent_run_id=fb.agent_run_id,
        rating=fb.rating,
        comment=fb.comment,
        channel=fb.channel,
        actor_label=fb.actor_label,
        deduplicated=False,
        message="Feedback recorded.",
        created_at=fb.created_at,
    )


@router.post(
    "/webhooks/graph-mail",
    response_model=GraphMailWebhookResponse,
    operation_id="ingestGraphMailWebhook",
    dependencies=[Depends(require_webhook_secret)],
)
async def ingest_graph_mail_webhook(
    payload: GraphMailWebhookRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> GraphMailWebhookResponse:
    """Ingest attachment-free public text/URL emails from Microsoft Graph into Event rows.

    Hard invariant: any inbound email indicating attachments is rejected with HTTP 400
    without persisting any attachment metadata or bytes.
    """
    raw_body = await request.body()
    raw_dict: dict[str, Any] | None = None
    if raw_body:
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
            if isinstance(parsed, dict):
                raw_dict = parsed
        except (ValueError, UnicodeDecodeError):
            raw_dict = None

    if check_inbound_mail_attachments(payload) or (
        raw_dict is not None and check_inbound_mail_attachments(raw_dict)
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=ATTACHMENT_REJECTION_MESSAGE,
        )

    raw_ext_id = (payload.external_id or payload.message_id or "").strip()
    external_id = raw_ext_id or None

    if external_id is not None:
        existing = await db.scalar(select(Event).where(Event.external_id == external_id))
        if existing is not None:
            return GraphMailWebhookResponse(
                accepted=True,
                deduplicated=True,
                event_id=existing.id,
                external_id=existing.external_id,
                twin_id=existing.twin_id,
                message="Duplicate email event already ingested.",
            )

    twin_id = await _resolve_twin_id(
        db,
        twin_id=payload.twin_id,
        twin_slug=payload.twin_slug,
    )
    sender_address = _extract_sender_address(payload.sender)
    subject = payload.subject.strip() or "Public market briefing"
    summary = payload.body_text.strip() or subject
    citations = _extract_citations(payload.source_urls, payload.body_text, source="graph_mail")

    # Explicitly persist only sanitized public text and URLs (zero attachment fields).
    sanitized_payload: dict[str, Any] = {
        "subject": subject,
        "sender": sender_address,
        "source_urls": [c["url"] for c in citations],
        "has_attachments": False,
    }

    occurred_at = payload.received_at or utcnow()
    if occurred_at.tzinfo is None:
        occurred_at = occurred_at.replace(tzinfo=UTC)
    else:
        occurred_at = occurred_at.astimezone(UTC)

    event = Event(
        twin_id=twin_id,
        external_id=external_id,
        source="graph_mail",
        severity=payload.severity,
        title=subject[:300],
        summary=summary,
        raw_payload=sanitized_payload,
        citations=citations,
        triage_status="pending",
        occurred_at=occurred_at,
    )
    db.add(event)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if external_id is not None:
            existing = await db.scalar(select(Event).where(Event.external_id == external_id))
            if existing is not None:
                return GraphMailWebhookResponse(
                    accepted=True,
                    deduplicated=True,
                    event_id=existing.id,
                    external_id=existing.external_id,
                    twin_id=existing.twin_id,
                    message="Duplicate email event already ingested.",
                )
        raise

    await db.refresh(event)
    return GraphMailWebhookResponse(
        accepted=True,
        deduplicated=False,
        event_id=event.id,
        external_id=event.external_id,
        twin_id=event.twin_id,
        message="Public email event ingested.",
    )


@router.post(
    "/webhooks/teams",
    response_model=TeamsWebhookResponse,
    operation_id="ingestTeamsWebhook",
    dependencies=[Depends(require_webhook_secret)],
)
async def ingest_teams_webhook(
    payload: TeamsWebhookRequest,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> TeamsWebhookResponse:
    """Process inbound Microsoft Teams Adaptive Card feedback actions or alert notes."""
    is_feedback = (
        payload.action_type == "feedback"
        or payload.token is not None
        or (payload.action_type is None and payload.rating is not None)
    )

    if is_feedback:
        if payload.token is not None:
            fb_res = await _persist_token_feedback(
                db,
                settings,
                token=payload.token,
                comment=payload.comment,
                channel_override="teams",
            )
            return TeamsWebhookResponse(
                accepted=True,
                kind="feedback",
                deduplicated=fb_res.deduplicated,
                feedback_id=fb_res.id,
                message=fb_res.message,
            )

        clean_rating = (payload.rating or "").strip().lower()
        if not clean_rating:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Teams feedback action requires either a signed token or a rating.",
            )

        twin_id = await _resolve_twin_id(
            db,
            twin_id=payload.twin_id,
            twin_slug=payload.twin_slug,
        )
        await _validate_strict_feedback_refs(
            db,
            twin_id=None,  # already validated above
            event_id=payload.event_id,
            agent_run_id=payload.agent_run_id,
        )

        clean_comment = (
            payload.comment.strip() if payload.comment and payload.comment.strip() else None
        )
        fb = Feedback(
            twin_id=twin_id,
            event_id=payload.event_id,
            agent_run_id=payload.agent_run_id,
            rating=clean_rating,
            comment=clean_comment,
            channel="teams",
            actor_label=(
                payload.actor_label.strip()
                if payload.actor_label and payload.actor_label.strip()
                else None
            ),
        )
        db.add(fb)
        await db.commit()
        await db.refresh(fb)
        return TeamsWebhookResponse(
            accepted=True,
            kind="feedback",
            deduplicated=False,
            feedback_id=fb.id,
            message="Teams feedback recorded.",
        )

    title = (payload.title or "").strip()
    body_text = payload.text.strip()
    if not title and not body_text:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Teams alert note requires a non-empty title or text.",
        )

    external_id = (payload.external_id or "").strip() or None
    if external_id is not None:
        existing = await db.scalar(select(Event).where(Event.external_id == external_id))
        if existing is not None:
            return TeamsWebhookResponse(
                accepted=True,
                kind="event",
                deduplicated=True,
                event_id=existing.id,
                message="Duplicate Teams alert note already ingested.",
            )

    twin_id = await _resolve_twin_id(
        db,
        twin_id=payload.twin_id,
        twin_slug=payload.twin_slug,
    )
    resolved_title = (title or body_text[:120])[:300]
    citations = _extract_citations(payload.source_urls, body_text, source="teams")

    event = Event(
        twin_id=twin_id,
        external_id=external_id,
        source="teams",
        severity=payload.severity,
        title=resolved_title,
        summary=body_text or resolved_title,
        raw_payload={
            "actor_label": payload.actor_label,
            "source_urls": [c["url"] for c in citations],
        },
        citations=citations,
        triage_status="pending",
    )
    db.add(event)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if external_id is not None:
            existing = await db.scalar(select(Event).where(Event.external_id == external_id))
            if existing is not None:
                return TeamsWebhookResponse(
                    accepted=True,
                    kind="event",
                    deduplicated=True,
                    event_id=existing.id,
                    message="Duplicate Teams alert note already ingested.",
                )
        raise

    await db.refresh(event)
    return TeamsWebhookResponse(
        accepted=True,
        kind="event",
        deduplicated=False,
        event_id=event.id,
        message="Teams alert note recorded.",
    )


@router.get(
    "/feedback",
    response_model=FeedbackConfirmationPreview,
    operation_id="previewSignedFeedback",
)
async def preview_signed_feedback(
    request: Request,
    token: str = Query(..., min_length=1, description="HMAC-SHA256 signed feedback token"),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> HTMLResponse | JSONResponse:
    """Read-only confirmation view for signed feedback links (Safe Links protected).

    Validates the HMAC token without mutating database state; callers confirm via POST.
    """
    try:
        verified = verify_feedback_token(settings, token)
    except InvalidFeedbackTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    fingerprint = feedback_token_fingerprint(token)
    existing_id = await db.scalar(select(Feedback.id).where(Feedback.actor_label == fingerprint))
    already_recorded = existing_id is not None

    preview = FeedbackConfirmationPreview(
        valid=True,
        requires_confirmation=True,
        rating=verified.rating,
        channel=verified.channel,
        twin_id=verified.twin_id,
        event_id=verified.event_id,
        agent_run_id=verified.agent_run_id,
        recipient=verified.recipient,
        already_recorded=already_recorded,
        confirm_url="/api/feedback/confirm",
        message=(
            "Feedback already recorded."
            if already_recorded
            else "Confirm your calibration feedback submission via POST."
        ),
    )
    if _prefers_json(request):
        return JSONResponse(
            content=preview.model_dump(mode="json"),
            headers={"Cache-Control": "no-store"},
        )
    return HTMLResponse(
        content=_render_feedback_confirm_html(token=token, preview=preview),
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/feedback/confirm",
    response_model=FeedbackResponse,
    operation_id="confirmSignedFeedback",
)
async def confirm_signed_feedback(
    request: Request,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> HTMLResponse | JSONResponse:
    """Confirm and persist a signed feedback token via HTML form POST or JSON POST."""
    raw_body = await request.body()
    content_type = request.headers.get("content-type", "").lower()

    token: str | None = None
    comment: str | None = None

    if "application/json" in content_type:
        try:
            parsed_json = json.loads(raw_body.decode("utf-8")) if raw_body else {}
        except (ValueError, UnicodeDecodeError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid JSON payload.",
            ) from exc
        if isinstance(parsed_json, dict):
            raw_token = parsed_json.get("token")
            raw_comment = parsed_json.get("comment")
            if isinstance(raw_token, str):
                token = raw_token
            if isinstance(raw_comment, str):
                comment = raw_comment
    else:
        try:
            form_fields = parse_qs(raw_body.decode("utf-8"), keep_blank_values=False)
        except UnicodeDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid form encoding.",
            ) from exc
        token_values = form_fields.get("token")
        comment_values = form_fields.get("comment")
        token = token_values[0] if token_values else None
        comment = comment_values[0] if comment_values else None

    if not token or not token.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A signed feedback token is required.",
        )

    result = await _persist_token_feedback(
        db,
        settings,
        token=token,
        comment=comment,
    )
    if _prefers_json(request):
        return JSONResponse(
            content=result.model_dump(mode="json"),
            headers={"Cache-Control": "no-store"},
        )
    return HTMLResponse(
        content=_render_feedback_receipt_html(result),
        headers={"Cache-Control": "no-store"},
    )


@router.post(
    "/feedback",
    response_model=FeedbackResponse,
    operation_id="createFeedback",
)
async def create_feedback(
    payload: FeedbackCreateRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FeedbackResponse:
    """Persist calibration feedback via either a signed token or authenticated web UI submission."""
    if payload.token is not None:
        channel_override = payload.channel if "channel" in payload.model_fields_set else None
        return await _persist_token_feedback(
            db,
            settings,
            token=payload.token,
            comment=payload.comment,
            channel_override=channel_override,
        )

    if not is_request_unlocked(request, settings):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=(
                "Direct feedback submission requires valid Shadowbook access cookie. "
                "Unlock via /api/auth/unlock."
            ),
        )

    clean_rating = (payload.rating or "").strip().lower()
    if clean_rating not in CANONICAL_FEEDBACK_RATINGS:
        allowed = ", ".join(sorted(CANONICAL_FEEDBACK_RATINGS))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Rating must be one of: {allowed}.",
        )

    clean_actor = (
        payload.actor_label.strip() if payload.actor_label and payload.actor_label.strip() else None
    )
    if clean_actor is not None and clean_actor.lower().startswith("token:"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="actor_label cannot start with reserved prefix 'token:'.",
        )

    await _validate_strict_feedback_refs(
        db,
        twin_id=payload.twin_id,
        event_id=payload.event_id,
        agent_run_id=payload.agent_run_id,
    )

    fb = Feedback(
        twin_id=payload.twin_id,
        event_id=payload.event_id,
        agent_run_id=payload.agent_run_id,
        rating=clean_rating,
        comment=payload.comment.strip() if payload.comment and payload.comment.strip() else None,
        channel="web",
        actor_label=clean_actor,
    )
    db.add(fb)
    await db.commit()
    await db.refresh(fb)
    return FeedbackResponse(
        id=fb.id,
        twin_id=fb.twin_id,
        event_id=fb.event_id,
        agent_run_id=fb.agent_run_id,
        rating=fb.rating,
        comment=fb.comment,
        channel=fb.channel,
        actor_label=fb.actor_label,
        deduplicated=False,
        message="Feedback recorded.",
        created_at=fb.created_at,
    )
