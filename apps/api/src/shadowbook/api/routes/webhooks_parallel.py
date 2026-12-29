"""Parallel Web Systems monitor webhook receiver with HMAC-SHA256 verification and triage."""

from __future__ import annotations

import base64
import binascii
import contextlib
import hashlib
import hmac
import json
import logging
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError
from pydantic_ai.models import Model
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.agents.triage import triage_monitor_event
from shadowbook.api.dependencies import get_parallel_client, get_triage_model_override
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import utcnow
from shadowbook.db.models import AgentRun, Event, Monitor, Twin
from shadowbook.db.session import get_db
from shadowbook.parallel.client import ParallelClient, SpendCapExceededError
from shadowbook.schemas.triage import ParallelWebhookPayload, ParallelWebhookResponse

logger = logging.getLogger(__name__)

# Parallel's doubling backoff from 5 seconds fits about 15 deliveries into its 48-hour window.
_MAX_TRIAGE_ATTEMPTS = 15

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


def _is_valid_parallel_signature(
    *,
    secret: str,
    webhook_id: str,
    timestamp: str,
    signature_header: str,
    raw_body: bytes,
) -> bool:
    """Check a Standard Webhooks signature: `v1,<base64>` over `id.timestamp.body`.

    Timestamp age is deliberately not enforced: Parallel retries for up to 48 hours without
    documenting whether it re-stamps attempts. Replays are deduplicated by event ID, and events
    whose triage failed can only be retried `_MAX_TRIAGE_ATTEMPTS` times.
    """
    # Parallel still signs with the whole secret as the raw key for some older accounts.
    keys = [secret.encode("utf-8")]
    with contextlib.suppress(binascii.Error, ValueError):
        keys.append(base64.b64decode(secret.removeprefix("whsec_"), validate=True))

    signed = f"{webhook_id}.{timestamp}.".encode() + raw_body
    expected = [base64.b64encode(hmac.new(k, signed, hashlib.sha256).digest()) for k in keys if k]
    # The header holds several space-delimited signatures while a secret is being rotated.
    for part in signature_header.split():
        version, _, provided = part.partition(",")
        if version == "v1" and any(
            hmac.compare_digest(provided.encode("utf-8"), candidate) for candidate in expected
        ):
            return True
    return False


def _verify_webhook_signature(
    request: Request,
    raw_body: bytes,
    settings: Settings,
) -> None:
    """Verify HMAC-SHA256 signature on incoming webhook requests (fail-closed by default).

    Parallel callbacks carry `webhook-signature` and use Parallel's account secret. Internally
    generated events use a hex body signature with Shadowbook's own `WEBHOOK_SECRET`.
    """
    parallel_sig = request.headers.get("webhook-signature")
    secret = (settings.parallel_webhook_secret if parallel_sig else settings.webhook_secret).strip()
    if not secret:
        if settings.allow_unsigned_webhooks_in_dev and not settings.is_production:
            return
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Webhook signature verification is not configured.",
        )

    if parallel_sig:
        if not _is_valid_parallel_signature(
            secret=secret,
            webhook_id=request.headers.get("webhook-id", ""),
            timestamp=request.headers.get("webhook-timestamp", ""),
            signature_header=parallel_sig,
            raw_body=raw_body,
        ):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid Parallel webhook signature.",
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
        secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(provided.lower().encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid webhook HMAC signature.",
        )


async def _fetch_findings(
    parallel: ParallelClient,
    payload: ParallelWebhookPayload,
    raw_dict: dict[str, Any],
    *,
    monitor: Monitor,
    event_group_id: str,
) -> tuple[ParallelWebhookPayload, dict[str, Any]]:
    """Fetch the findings a Parallel callback refers to.

    Failures return 502/503 because Parallel only redelivers on those (not on other 4xx).
    """
    try:
        fetched = await parallel.get_monitor_events(
            monitor.parallel_monitor_id or "",
            event_group_id=event_group_id,
            twin_id=monitor.twin_id,
        )
        enriched = payload.with_monitor_events(fetched.events)
    except SpendCapExceededError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except (httpx.HTTPError, ValueError) as exc:
        logger.exception("Failed to fetch Parallel monitor events for %s", event_group_id)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Failed to fetch Parallel monitor events.",
        ) from exc
    if enriched is None:
        logger.warning("Parallel returned no findings for event group %s", event_group_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Parallel monitor events are not available yet.",
        )
    return enriched, {**raw_dict, "monitor_events": fetched.events}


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

    if payload.type and payload.type.startswith("monitor.execution."):
        # Run completed without findings, or failed: nothing to triage.
        logger.info("Ignoring Parallel webhook %s", payload.type)
        return ParallelWebhookResponse(status="ignored")

    external_id = (
        payload.resolved_external_id() or f"body-sha256:{hashlib.sha256(raw_body).hexdigest()}"
    )
    existing_stmt = select(Event).where(Event.external_id == external_id)
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        existing_stmt = existing_stmt.with_for_update()
    existing = (await db.execute(existing_stmt)).scalar_one_or_none()
    if existing is not None and existing.triage_status != "failed":
        return await _build_duplicate_response(db, existing)

    monitor: Monitor | None = None
    twin: Twin | None = None

    if existing is not None:
        # Allow retries to re-triage a previously failed delivery while preserving the event row,
        # but only so often: a captured callback stays validly signed forever.
        attempts = await db.scalar(
            select(func.count(AgentRun.id)).where(
                AgentRun.event_id == existing.id, AgentRun.agent_name == "triage"
            )
        )
        if int(attempts or 0) >= _MAX_TRIAGE_ATTEMPTS:
            logger.error("Giving up on webhook event %s after %s attempts", existing.id, attempts)
            return await _build_duplicate_response(db, existing)
        event = existing
        event.triage_status = "pending"
        if event.twin_id is not None:
            twin = await db.get(Twin, event.twin_id)
        if twin is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No matching Deal Digital Twin found for retry webhook event.",
            )
    else:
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

        event_group_id = payload.event_group_id()
        if event_group_id is not None and monitor is not None:
            payload, raw_dict = await _fetch_findings(
                parallel, payload, raw_dict, monitor=monitor, event_group_id=event_group_id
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
            occurred_at=payload.occurred_at or payload.timestamp or now,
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

    try:
        triage_result = await triage_monitor_event(
            db=db,
            parallel=parallel,
            settings=settings,
            event=event,
            model_override=model_override,
        )
    except Exception as exc:
        logger.exception("Triage evaluation failed for webhook event %s", event.id)
        if event.triage_status != "failed":
            event.triage_status = "failed"
        try:
            await db.commit()
        except Exception:
            logger.exception("Failed to commit failed triage audit trail for event %s", event.id)
            await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Triage evaluation failed.",
        ) from exc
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
