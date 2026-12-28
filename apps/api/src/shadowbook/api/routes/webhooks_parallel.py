"""Parallel Web Systems monitor webhook receiver with HMAC-SHA256 verification and triage."""

from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError
from pydantic_ai.models import Model
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.agents.triage import triage_monitor_event
from shadowbook.api.dependencies import get_parallel_client, get_triage_model_override
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import utcnow
from shadowbook.db.models import Event, Monitor, Twin
from shadowbook.db.session import get_db
from shadowbook.parallel.client import ParallelClient
from shadowbook.schemas.triage import ParallelWebhookPayload, ParallelWebhookResponse

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


def _verify_webhook_signature(
    request: Request,
    raw_body: bytes,
    settings: Settings,
) -> None:
    """Verify HMAC-SHA256 signature on incoming webhook requests when webhook_secret is set."""
    if not settings.webhook_secret:
        if settings.is_production:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Webhook signature verification is not configured.",
            )
        return

    raw_sig = request.headers.get("x-shadowbook-signature") or request.headers.get(
        "x-parallel-signature"
    )
    if not raw_sig or not raw_sig.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing webhook HMAC signature header.",
        )

    provided = raw_sig.strip()
    if provided.lower().startswith("sha256="):
        provided = provided[7:].strip()

    expected = hmac.new(
        settings.webhook_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(provided.lower().encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook HMAC signature.",
        )


async def _build_duplicate_response(
    db: AsyncSession,
    existing: Event,
) -> ParallelWebhookResponse:
    twin_slug: str | None = None
    if existing.twin_id is not None:
        twin = await db.get(Twin, existing.twin_id)
        if twin is not None:
            twin_slug = twin.slug
    return ParallelWebhookResponse(
        status="duplicate",
        deduplicated=True,
        event_id=existing.id,
        twin_slug=twin_slug,
        severity=existing.severity,
        triage_status=existing.triage_status,
    )


@router.post(
    "/parallel",
    response_model=ParallelWebhookResponse,
    operation_id="receiveParallelWebhook",
)
async def receive_parallel_webhook(
    request: Request,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
    parallel: ParallelClient = Depends(get_parallel_client),
    model_override: Model | str | None = Depends(get_triage_model_override),
) -> ParallelWebhookResponse:
    """Receive, verify, deduplicate, and triage an incoming Parallel monitor webhook event."""
    raw_body = await request.body()
    _verify_webhook_signature(request, raw_body, settings)

    try:
        raw_dict: Any = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook payload must be valid UTF-8 JSON.",
        ) from exc

    if not isinstance(raw_dict, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Webhook payload must be a JSON object.",
        )

    try:
        payload = ParallelWebhookPayload.model_validate(raw_dict)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=exc.errors(),
        ) from exc

    external_id = payload.resolved_external_id()
    if external_id:
        existing = (
            await db.execute(select(Event).where(Event.external_id == external_id))
        ).scalar_one_or_none()
        if existing is not None:
            return await _build_duplicate_response(db, existing)

    monitor: Monitor | None = None
    twin: Twin | None = None

    parallel_monitor_id = payload.resolved_monitor_id()
    if parallel_monitor_id:
        monitor = (
            await db.execute(
                select(Monitor).where(Monitor.parallel_monitor_id == parallel_monitor_id)
            )
        ).scalar_one_or_none()
        if monitor is not None:
            twin = await db.get(Twin, monitor.twin_id)

    if twin is None and payload.twin_slug:
        twin = (
            await db.execute(select(Twin).where(Twin.slug == payload.twin_slug.strip()))
        ).scalar_one_or_none()

    if twin is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No matching monitor or Deal Digital Twin found for webhook payload.",
        )

    now = utcnow()
    if monitor is not None:
        monitor.last_triggered_at = now

    event = Event(
        twin_id=twin.id,
        monitor_id=monitor.id if monitor is not None else None,
        external_id=external_id,
        source="parallel_monitor",
        severity=payload.severity or "info",
        title=payload.resolved_title(),
        summary=payload.resolved_summary(),
        raw_payload=raw_dict,
        citations=payload.resolved_citations(),
        triage_status="pending",
        occurred_at=payload.occurred_at or now,
    )
    db.add(event)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        if external_id:
            existing = (
                await db.execute(select(Event).where(Event.external_id == external_id))
            ).scalar_one_or_none()
            if existing is not None:
                return await _build_duplicate_response(db, existing)
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conflicting webhook event record.",
        ) from exc

    triage_result = await triage_monitor_event(
        db=db,
        parallel=parallel,
        settings=settings,
        event=event,
        model_override=model_override,
    )
    await db.commit()

    return ParallelWebhookResponse(
        status="processed",
        deduplicated=False,
        event_id=event.id,
        twin_slug=twin.slug,
        severity=event.severity,
        triage_status=event.triage_status,
        updated_hypotheses=len(triage_result.updated_hypothesis_ids),
        breached_hypotheses=len(triage_result.breached_hypothesis_ids),
        agent_run_id=triage_result.agent_run.id,
        decision=triage_result.decision,
    )
