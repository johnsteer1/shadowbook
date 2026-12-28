"""Webhook ingestion routes (Graph Mail, Teams) and HMAC calibration feedback endpoints."""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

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
    FeedbackCreateRequest,
    FeedbackResponse,
    GraphMailWebhookRequest,
    GraphMailWebhookResponse,
    TeamsWebhookRequest,
    TeamsWebhookResponse,
)

router = APIRouter(tags=["channels"])

_URL_PATTERN = re.compile(r"https?://[^\s<>\"'\)\]]+", re.IGNORECASE)


async def require_webhook_secret(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> None:
    """Validate X-Webhook-Secret or X-Shadowbook-Signature when webhook_secret is configured."""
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
        raw_header = signature_header.strip()
        if hmac.compare_digest(raw_header.encode("utf-8"), expected_bytes):
            return

        raw_body = await request.body()
        expected_hmac = hmac.new(expected_bytes, raw_body, hashlib.sha256).hexdigest()
        candidate_sig = raw_header
        if candidate_sig.lower().startswith("sha256="):
            candidate_sig = candidate_sig[7:].strip()
        if hmac.compare_digest(candidate_sig.encode("utf-8"), expected_hmac.encode("utf-8")):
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

    fingerprint = feedback_token_fingerprint(token)
    channel = (channel_override or verified.channel).strip().lower() or "email"

    existing = await db.scalar(
        select(Feedback).where(
            Feedback.actor_label == fingerprint,
            Feedback.rating == verified.rating,
            Feedback.channel == channel,
        )
    )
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
    if isinstance(occurred_at, datetime) and occurred_at.tzinfo is None:
        occurred_at = occurred_at.replace(tzinfo=UTC)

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
    response_model=FeedbackResponse,
    operation_id="recordSignedFeedback",
)
async def record_signed_feedback(
    token: str = Query(..., min_length=1, description="HMAC-SHA256 signed feedback token"),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FeedbackResponse:
    """One-click signed link handler for Outlook email digests and Teams Adaptive Cards."""
    return await _persist_token_feedback(db, settings, token=token)


@router.post(
    "/feedback",
    response_model=FeedbackResponse,
    operation_id="createFeedback",
)
async def create_feedback(
    payload: FeedbackCreateRequest,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> FeedbackResponse:
    """Persist calibration feedback via either a signed token or direct web UI submission."""
    if payload.token is not None:
        return await _persist_token_feedback(
            db,
            settings,
            token=payload.token,
            comment=payload.comment,
        )

    clean_rating = (payload.rating or "").strip().lower()
    if not clean_rating:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Either a signed token or a non-empty rating is required.",
        )

    clean_channel = payload.channel.strip().lower() or "web"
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
        channel=clean_channel,
        actor_label=(
            payload.actor_label.strip()
            if payload.actor_label and payload.actor_label.strip()
            else None
        ),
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
