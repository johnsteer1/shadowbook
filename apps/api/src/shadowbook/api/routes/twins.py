"""Read and mutation routes for Deal Digital Twins."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import httpx
from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from pydantic import ValidationError
from pydantic_ai.models import Model
from sqlalchemy import desc, func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shadowbook.agents.triage import (
    TriageTimeoutError,
    evaluate_hypothesis_status,
    triage_monitor_event,
)
from shadowbook.api.auth import require_paid_access
from shadowbook.api.dependencies import get_parallel_client, get_triage_model_override
from shadowbook.config import Settings, get_settings
from shadowbook.db.base import utcnow
from shadowbook.db.models import Event, Hypothesis, HypothesisHistory, Monitor, Twin
from shadowbook.db.session import get_db
from shadowbook.parallel.client import ParallelClient, ParallelSearchResponse, SpendCapExceededError
from shadowbook.schemas.twins import (
    DeepResearchRequest,
    DeepResearchResponse,
    EventHypothesisDelta,
    EventSummary,
    HypothesisHistoryPoint,
    HypothesisSummary,
    MonitorSummary,
    PromoteHypothesisInput,
    PromoteTwinRequest,
    TwinDetailResponse,
    TwinListResponse,
    TwinSummary,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/twins", tags=["twins"])

# Held from the count until the new monitor commits, so concurrent requests cannot exceed the cap.
_MONITOR_CAP_LOCK_KEY = 738_219_403
# Seeded demo monitors (scripts/seed_showcase.py) carry placeholder IDs and never bill.
_SHOWCASE_MONITOR_ID_PREFIX = "mon_showcase_"

_SLUG_NON_ALNUM = re.compile(r"[^a-z0-9]+")

# Scrape noise shed from search excerpts before they are shown as citation evidence.
# Bounded, non-backtracking markdown link matcher (avoids ReDoS on unmatched brackets).
_MD_LINK = re.compile(r"\[([^\[\]]{1,200})\]\([^()\s]{1,500}\)")
_MD_HEADER = re.compile(r"^[ \t]{0,3}#{1,6}(?:[ \t]+|$)", re.MULTILINE)
_MD_EMPHASIS = re.compile(r"\*\*|__")
_MD_ESCAPED_PUNCT = re.compile(r"\\([.+\-*_#!()\[\]])")
_WHITESPACE = re.compile(r"\s+")


def _clean_search_excerpt(text: str, max_len: int = 600) -> str:
    """Strip raw PDF/markdown scrape noise from a search excerpt before citing it."""
    # Bound the input before running any regex so hostile scrape payloads stay linear-time.
    input_limit = max(max_len * 8, 4096)
    cleaned = _MD_LINK.sub(r"\1", text[:input_limit])
    cleaned = _MD_HEADER.sub("", cleaned)
    cleaned = _MD_EMPHASIS.sub("", cleaned)
    cleaned = _MD_ESCAPED_PUNCT.sub(r"\1", cleaned)
    cleaned = _WHITESPACE.sub(" ", cleaned).strip()
    if len(cleaned) <= max_len:
        return cleaned
    return cleaned[: max_len - 1].rstrip() + "\u2026"


def _serialize_event(event: Event) -> EventSummary:
    """Serialize an Event, lifting triage metadata out of raw_payload when it is present."""
    summary = EventSummary.model_validate(event)
    triage = (event.raw_payload or {}).get("triage")
    if not isinstance(triage, dict):
        return summary

    deltas: list[EventHypothesisDelta] = []
    raw_deltas = triage.get("hypothesis_deltas")
    if isinstance(raw_deltas, list):
        for raw_delta in raw_deltas:
            try:
                deltas.append(EventHypothesisDelta.model_validate(raw_delta))
            except ValidationError:
                continue

    recommended_action = triage.get("recommended_action")
    return summary.model_copy(
        update={
            "recommended_action": (
                recommended_action if isinstance(recommended_action, str) else None
            ),
            "hypothesis_deltas": deltas,
        }
    )


def _sort_ts(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _slugify(raw: str) -> str:
    cleaned = _SLUG_NON_ALNUM.sub("-", raw.strip().lower()).strip("-")
    return cleaned[:116]


async def _enforce_monitor_cap(
    db: AsyncSession, settings: Settings, *, additional: int = 1
) -> None:
    """Refuse registration once the maximum number of live Parallel monitors would be exceeded."""
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        await db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": _MONITOR_CAP_LOCK_KEY})
    active = await db.scalar(
        select(func.count(Monitor.id)).where(
            Monitor.status == "active",
            Monitor.parallel_monitor_id.is_not(None),
            ~Monitor.parallel_monitor_id.startswith(_SHOWCASE_MONITOR_ID_PREFIX, autoescape=True),
        )
    )
    cap = settings.max_active_parallel_monitors
    if int(active or 0) + additional > cap:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Limit of {cap} active live monitors reached. "
                "Promote without live registration, or raise MAX_ACTIVE_PARALLEL_MONITORS."
            ),
        )


async def _cancel_parallel_monitors(parallel: ParallelClient, monitor_ids: list[str]) -> None:
    """Best-effort cancel of Parallel monitors created before a failed promote."""
    for monitor_id in monitor_ids:
        try:
            await parallel.cancel_monitor(monitor_id)
        except Exception:
            logger.exception(
                "Failed to cancel orphaned Parallel monitor %s after promote failure",
                monitor_id,
            )


async def _resolve_unique_slug(
    db: AsyncSession,
    *,
    requested_slug: str | None,
    name: str,
) -> str:
    if requested_slug is not None and requested_slug.strip():
        slug = _slugify(requested_slug)
        if not slug:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Provided slug must contain alphanumeric characters.",
            )
        existing = await db.scalar(select(Twin.id).where(Twin.slug == slug))
        if existing is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"A Deal Digital Twin with slug '{slug}' already exists.",
            )
        return slug

    base = _slugify(name) or "deal-twin"
    candidate = base
    suffix = 2
    while await db.scalar(select(Twin.id).where(Twin.slug == candidate)) is not None:
        candidate = f"{base[:108]}-{suffix}"
        suffix += 1
        if suffix > 25:
            candidate = f"{base[:108]}-{uuid.uuid4().hex[:6]}"
            break
    return candidate


async def _load_twin_detail(db: AsyncSession, slug: str) -> TwinDetailResponse:
    stmt = (
        select(Twin)
        .where(Twin.slug == slug)
        .options(
            selectinload(Twin.hypotheses).selectinload(Hypothesis.history),
            selectinload(Twin.monitors),
            selectinload(Twin.events),
        )
    )
    twin = (await db.execute(stmt)).scalar_one_or_none()
    if twin is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Twin '{slug}' not found.",
        )

    hypotheses = [
        HypothesisSummary(
            id=h.id,
            twin_id=h.twin_id,
            title=h.title,
            description=h.description,
            category=h.category,
            current_prob=h.current_prob,
            breach_threshold=h.breach_threshold,
            direction=h.direction,
            status=h.status,
            evidence_summary=h.evidence_summary,
            updated_at=h.updated_at,
            history=[
                HypothesisHistoryPoint.model_validate(pt)
                for pt in sorted(h.history, key=lambda item: _sort_ts(item.recorded_at))
            ],
        )
        for h in sorted(twin.hypotheses, key=lambda item: _sort_ts(item.created_at))
    ]
    monitors = [
        MonitorSummary.model_validate(m)
        for m in sorted(twin.monitors, key=lambda item: _sort_ts(item.created_at))
    ]
    events = [
        _serialize_event(e)
        for e in sorted(twin.events, key=lambda item: _sort_ts(item.occurred_at), reverse=True)
    ]

    return TwinDetailResponse(
        id=twin.id,
        slug=twin.slug,
        name=twin.name,
        asset_class=twin.asset_class,
        market=twin.market,
        submarket=twin.submarket,
        status=twin.status,
        is_showcase=twin.is_showcase,
        thesis_summary=twin.thesis_summary,
        public_address=twin.public_address,
        public_source_urls=twin.public_source_urls,
        metadata_json=twin.metadata_json,
        created_at=twin.created_at,
        updated_at=twin.updated_at,
        hypotheses=hypotheses,
        monitors=monitors,
        events=events,
    )


@router.get("", response_model=TwinListResponse, operation_id="listTwins")
async def list_twins(
    showcase_only: bool = Query(default=False),
    asset_class: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
) -> TwinListResponse:
    """List Deal Digital Twins with hypothesis and event rollups."""
    stmt = select(Twin).order_by(desc(Twin.is_showcase), desc(Twin.updated_at))
    if showcase_only:
        stmt = stmt.where(Twin.is_showcase.is_(True))
    if asset_class:
        stmt = stmt.where(Twin.asset_class == asset_class)

    twins = list((await db.execute(stmt)).scalars().all())
    twin_ids = [twin.id for twin in twins]

    hyp_counts: dict[object, int] = {}
    breach_counts: dict[object, int] = {}
    event_counts: dict[object, int] = {}

    if twin_ids:
        hyp_rows = await db.execute(
            select(Hypothesis.twin_id, func.count(Hypothesis.id))
            .where(Hypothesis.twin_id.in_(twin_ids))
            .group_by(Hypothesis.twin_id)
        )
        hyp_counts = {row[0]: int(row[1]) for row in hyp_rows.all()}

        breach_rows = await db.execute(
            select(Hypothesis.twin_id, func.count(Hypothesis.id))
            .where(Hypothesis.twin_id.in_(twin_ids), Hypothesis.status == "breached")
            .group_by(Hypothesis.twin_id)
        )
        breach_counts = {row[0]: int(row[1]) for row in breach_rows.all()}

        event_rows = await db.execute(
            select(Event.twin_id, func.count(Event.id))
            .where(Event.twin_id.in_(twin_ids))
            .group_by(Event.twin_id)
        )
        event_counts = {row[0]: int(row[1]) for row in event_rows.all()}

    items = [
        TwinSummary(
            id=twin.id,
            slug=twin.slug,
            name=twin.name,
            asset_class=twin.asset_class,
            market=twin.market,
            submarket=twin.submarket,
            status=twin.status,
            is_showcase=twin.is_showcase,
            thesis_summary=twin.thesis_summary,
            public_address=twin.public_address,
            hypothesis_count=hyp_counts.get(twin.id, 0),
            breached_count=breach_counts.get(twin.id, 0),
            event_count=event_counts.get(twin.id, 0),
            updated_at=twin.updated_at,
        )
        for twin in twins
    ]
    return TwinListResponse(items=items, total=len(items))


@router.post(
    "/promote",
    response_model=TwinDetailResponse,
    status_code=status.HTTP_201_CREATED,
    operation_id="promoteTwin",
    dependencies=[Depends(require_paid_access)],
)
async def promote_twin(
    payload: PromoteTwinRequest,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
    parallel: ParallelClient = Depends(get_parallel_client),
) -> TwinDetailResponse:
    """Promote a public deal or screened report into a monitored Deal Digital Twin."""
    if payload.register_parallel_monitor and not settings.parallel_webhook_secret.strip():
        # Without it every callback is rejected, so the monitor would bill without ever reporting.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Live monitors are unavailable: PARALLEL_WEBHOOK_SECRET is not configured.",
        )

    slug = await _resolve_unique_slug(db, requested_slug=payload.slug, name=payload.name)
    now = utcnow()

    metadata_json: dict[str, Any] = {"promoted_via": "api"}
    for ontology_key in ("deal_type", "strategy", "role", "scale_and_basis", "counterparty"):
        ontology_value = getattr(payload, ontology_key)
        if isinstance(ontology_value, str):
            ontology_value = ontology_value.strip()
        if ontology_value:
            metadata_json[ontology_key] = ontology_value

    twin = Twin(
        slug=slug,
        name=payload.name.strip(),
        asset_class=payload.asset_class.strip(),
        market=payload.market.strip(),
        submarket=payload.submarket.strip() if payload.submarket else None,
        status="active",
        is_showcase=payload.is_showcase,
        thesis_summary=payload.thesis_summary.strip(),
        public_address=payload.public_address.strip() if payload.public_address else None,
        public_source_urls=payload.public_source_urls,
        metadata_json=metadata_json,
        created_at=now,
        updated_at=now,
    )
    db.add(twin)
    try:
        await db.flush()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"A Deal Digital Twin with slug '{slug}' already exists.",
        ) from exc

    hypothesis_inputs = payload.hypotheses or [
        PromoteHypothesisInput(
            title=f"{twin.market} {twin.asset_class} public fundamentals remain supportive",
            description=(
                f"Track municipal permits, zoning approvals, and public disclosures impacting "
                f"{twin.name} in {twin.market}."
            ),
            category="market",
            initial_prob=0.65,
            breach_threshold=0.35,
            direction="below",
            evidence_summary="Initial baseline created at Deal Digital Twin promotion.",
        )
    ]

    for item in hypothesis_inputs:
        initial_prob = round(item.initial_prob, 4)
        threshold = round(item.breach_threshold, 4)
        hyp_status = evaluate_hypothesis_status(
            probability=initial_prob,
            breach_threshold=threshold,
            direction=item.direction,
        )
        hyp = Hypothesis(
            twin_id=twin.id,
            title=item.title.strip(),
            description=item.description.strip(),
            category=item.category.strip() or "market",
            current_prob=initial_prob,
            breach_threshold=threshold,
            direction=item.direction,
            status=hyp_status,
            evidence_summary=(
                item.evidence_summary.strip()
                or "Initial underwriting baseline established at twin promotion."
            ),
            created_at=now,
            updated_at=now,
        )
        db.add(hyp)
        await db.flush()

        baseline = HypothesisHistory(
            hypothesis_id=hyp.id,
            event_id=None,
            previous_prob=initial_prob,
            new_prob=initial_prob,
            delta=0.0,
            rationale="Initial underwriting baseline established at twin promotion.",
            citations=[],
            recorded_at=now,
        )
        db.add(baseline)

    default_query = (
        f"{twin.name} {twin.market} {twin.asset_class} municipal permits zoning filings "
        f"public market updates"
    )
    default_name = f"{twin.name} Public Signal Monitor"

    if payload.monitors:
        monitors_to_create: list[tuple[str, str, str]] = [
            (item.name.strip(), item.query.strip(), item.frequency) for item in payload.monitors
        ]
    else:
        legacy_query = (
            payload.monitor_query.strip()
            if payload.monitor_query and payload.monitor_query.strip()
            else default_query
        )
        legacy_name = (
            payload.monitor_name.strip()
            if payload.monitor_name and payload.monitor_name.strip()
            else default_name
        )
        monitors_to_create = [(legacy_name, legacy_query, payload.monitor_frequency)]

    parallel_monitor_ids: list[str | None] = [None] * len(monitors_to_create)
    monitor_configs: list[dict[str, object]] = [{} for _ in monitors_to_create]
    created_parallel_ids: list[str] = []

    if payload.register_parallel_monitor:
        await _enforce_monitor_cap(db, settings, additional=len(monitors_to_create))
        webhook_url = f"{settings.public_web_url.rstrip('/')}/api/webhooks/parallel"
        for index, (_, monitor_query, monitor_frequency) in enumerate(monitors_to_create):
            try:
                mon_res = await parallel.create_monitor(
                    webhook_url=webhook_url,
                    query=monitor_query,
                    frequency=monitor_frequency,
                    monitor_type="event_stream",
                    twin_id=twin.id,
                )
            except SpendCapExceededError as exc:
                await db.rollback()
                await _cancel_parallel_monitors(parallel, created_parallel_ids)
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=str(exc),
                ) from exc
            except httpx.HTTPError as exc:
                await db.rollback()
                await _cancel_parallel_monitors(parallel, created_parallel_ids)
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f"Failed to register Parallel monitor: {exc}",
                ) from exc

            if not mon_res.monitor_id:
                await db.rollback()
                await _cancel_parallel_monitors(parallel, created_parallel_ids)
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail="Failed to register Parallel monitor: no monitor ID was returned.",
                )
            created_parallel_ids.append(mon_res.monitor_id)
            parallel_monitor_ids[index] = mon_res.monitor_id
            monitor_configs[index]["parallel_status"] = mon_res.status

    for index, (monitor_name, monitor_query, monitor_frequency) in enumerate(monitors_to_create):
        parallel_monitor_id = parallel_monitor_ids[index]
        db.add(
            Monitor(
                twin_id=twin.id,
                parallel_monitor_id=parallel_monitor_id,
                name=monitor_name,
                query=monitor_query,
                monitor_type="event_stream",
                frequency=monitor_frequency,
                status="active" if parallel_monitor_id else "unregistered",
                config_json=monitor_configs[index],
                created_at=now,
                updated_at=now,
            )
        )
    try:
        await db.commit()
    except Exception as exc:
        await db.rollback()
        await _cancel_parallel_monitors(parallel, created_parallel_ids)
        if isinstance(exc, IntegrityError):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Conflicting Deal Digital Twin or monitor record.",
            ) from exc
        logger.exception("Failed to commit promoted Deal Digital Twin '%s'", slug)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to persist promoted Deal Digital Twin.",
        ) from exc

    return await _load_twin_detail(db, twin.slug)


@router.get("/{slug}", response_model=TwinDetailResponse, operation_id="getTwinBySlug")
async def get_twin_by_slug(
    slug: str,
    db: AsyncSession = Depends(get_db),
) -> TwinDetailResponse:
    """Return full Deal Digital Twin detail including hypotheses, history, monitors, and events."""
    return await _load_twin_detail(db, slug)


async def _load_twin_with_hypotheses(db: AsyncSession, slug: str) -> Twin:
    """Load a twin with its hypotheses eagerly, or raise 404."""
    stmt = select(Twin).where(Twin.slug == slug).options(selectinload(Twin.hypotheses))
    twin = (await db.execute(stmt)).scalar_one_or_none()
    if twin is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Twin '{slug}' not found.",
        )
    return twin


def _build_deep_research_plan(twin: Twin, payload: DeepResearchRequest) -> tuple[str, list[str]]:
    """Return the search objective and at most three queries for a deep-research refresh."""
    focus_clause = payload.focus_prompt.strip() if payload.focus_prompt else ""
    objective = (
        f"Gather recent 100% public real estate market filings, municipal permits, zoning notices, "
        f"SEC disclosures, and leasing or supply updates relevant to {twin.name} "
        f"({twin.asset_class}) in {twin.market}"
        f"{f' ({twin.submarket})' if twin.submarket else ''}."
    )
    if focus_clause:
        objective = f"{objective} Focus specifically on: {focus_clause}"

    queries = [
        f"{twin.name} {twin.market} {twin.asset_class} public filings permits",
        f"{twin.market} {twin.submarket or twin.asset_class} commercial real estate supply",
    ]
    if focus_clause:
        queries.insert(0, f"{twin.market} {twin.asset_class} {focus_clause}"[:200])
    elif twin.hypotheses:
        queries.append(f"{twin.market} {twin.hypotheses[0].title}"[:200])
    return objective, queries[:3]


def _deep_research_citations(search_res: ParallelSearchResponse) -> list[dict[str, Any]]:
    """Normalize Parallel search hits into cleaned public citation payloads."""
    return [
        {
            "url": item.url,
            "title": (item.title or item.url)[:300],
            "excerpt": _clean_search_excerpt(" ".join(item.excerpts)),
            "published_at": item.publish_date,
        }
        for item in search_res.results
        if item.url
    ]


def _build_deep_research_event(
    twin: Twin,
    payload: DeepResearchRequest,
    queries: list[str],
    search_res: ParallelSearchResponse,
    citations: list[dict[str, Any]],
) -> Event:
    """Build the pending deep-research Event row (raw excerpts stay in raw_payload)."""
    excerpt_snippets = [
        f"{item.title or item.url}: {' '.join(item.excerpts[:2])}"
        for item in search_res.results[:4]
    ]
    raw_summary = (
        " | ".join(excerpt_snippets)[:3000]
        if excerpt_snippets
        else f"Deep research refresh completed for {twin.name} with no new public filings surfaced."
    )
    focus_clause = payload.focus_prompt.strip() if payload.focus_prompt else ""
    return Event(
        twin_id=twin.id,
        monitor_id=None,
        external_id=(
            f"deep-research:{search_res.search_id}:{uuid.uuid4().hex[:8]}"
            if search_res.search_id
            else None
        ),
        source="deep_research",
        severity="info",
        title=f"Deep Research Refresh: {twin.name}"[:300],
        summary=raw_summary,
        raw_payload={
            "search_id": search_res.search_id,
            "focus_prompt": focus_clause or None,
            "queries": queries,
            "result_count": len(search_res.results),
            "results": [r.model_dump(mode="json") for r in search_res.results],
        },
        citations=citations,
        triage_status="pending",
        occurred_at=utcnow(),
    )


async def _commit_failed_triage(db: AsyncSession, event: Event) -> None:
    """Persist the failed triage audit trail without masking the caller's error."""
    if event.triage_status != "failed":
        event.triage_status = "failed"
    try:
        await db.commit()
    except Exception:
        logger.exception("Failed to commit failed triage audit trail for event %s", event.id)
        with contextlib.suppress(Exception):
            await db.rollback()


@router.post(
    "/{slug}/deep-research",
    response_model=DeepResearchResponse,
    operation_id="runTwinDeepResearch",
    dependencies=[Depends(require_paid_access)],
)
async def run_twin_deep_research(
    slug: str,
    payload: DeepResearchRequest = Body(default_factory=DeepResearchRequest),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
    parallel: ParallelClient = Depends(get_parallel_client),
    model_override: Model | str | None = Depends(get_triage_model_override),
) -> DeepResearchResponse:
    """Run a targeted Parallel public-data search + triage refresh for a Deal Digital Twin."""
    twin = await _load_twin_with_hypotheses(db, slug)
    objective, queries = _build_deep_research_plan(twin, payload)

    try:
        search_res = await parallel.search(
            objective=objective,
            search_queries=queries,
            mode=payload.search_mode,
            max_results=payload.max_results,
            twin_id=twin.id,
        )
    except SpendCapExceededError as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=str(exc),
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Parallel search request failed: {exc}",
        ) from exc

    citations = _deep_research_citations(search_res)
    event = _build_deep_research_event(twin, payload, queries, search_res, citations)
    db.add(event)
    await db.flush()

    try:
        triage_result = await triage_monitor_event(
            db=db,
            parallel=parallel,
            settings=settings,
            event=event,
            model_override=model_override,
        )
    except TriageTimeoutError as exc:
        await _commit_failed_triage(db, event)
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail="Triage evaluation timed out.",
        ) from exc
    except Exception as exc:
        logger.exception("Triage evaluation failed for deep-research event %s", event.id)
        await _commit_failed_triage(db, event)
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Triage evaluation failed.",
        ) from exc
    await db.commit()

    refreshed_twin = await _load_twin_detail(db, twin.slug)
    return DeepResearchResponse(
        twin_slug=twin.slug,
        event=_serialize_event(event),
        decision=triage_result.decision,
        agent_run_id=triage_result.agent_run.id,
        search_result_count=len(search_res.results),
        updated_hypotheses=len(triage_result.updated_hypothesis_ids),
        breached_hypotheses=len(triage_result.breached_hypothesis_ids),
        twin=refreshed_twin,
    )


@router.post(
    "/{slug}/deep-research/stream",
    operation_id="streamTwinDeepResearch",
    dependencies=[Depends(require_paid_access)],
    responses={
        200: {
            "description": "Server-Sent Events stream of phase, result, done, or error.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
        },
        401: {"description": "Paid trigger requires valid Shadowbook access cookie."},
        404: {"description": "Unknown Deal Digital Twin slug."},
    },
)
async def stream_twin_deep_research(
    slug: str,
    request: Request,
    payload: DeepResearchRequest = Body(default_factory=DeepResearchRequest),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
    parallel: ParallelClient = Depends(get_parallel_client),
    model_override: Model | str | None = Depends(get_triage_model_override),
) -> StreamingResponse:
    """Stream a public-data deep-research refresh and triage pass as Server-Sent Events."""
    twin = await _load_twin_with_hypotheses(db, slug)
    objective, queries = _build_deep_research_plan(twin, payload)

    async def event_stream() -> AsyncIterator[str]:
        queue: asyncio.Queue[str | None] = asyncio.Queue()

        async def emit(event_name: str, data: dict[str, Any]) -> None:
            await queue.put(f"event: {event_name}\ndata: {json.dumps(data)}\n\n")

        async def emit_error(
            code: str,
            message: str,
            event: Event | None,
            *,
            commit_failed_triage: bool = True,
        ) -> None:
            event_id = str(event.id) if event is not None and event.id is not None else None
            if event is not None and commit_failed_triage:
                await _commit_failed_triage(db, event)
            await emit("error", {"code": code, "message": message, "event_id": event_id})

        async def _worker() -> None:
            event: Event | None = None
            triage_committed = False
            try:
                await emit(
                    "phase",
                    {"phase": "initializing", "message": "Preparing deep research queries..."},
                )
                await emit(
                    "phase",
                    {
                        "phase": "searching",
                        "message": "Searching public filings and market reports...",
                        "queries": queries,
                    },
                )
                search_res = await parallel.search(
                    objective=objective,
                    search_queries=queries,
                    mode=payload.search_mode,
                    max_results=payload.max_results,
                    twin_id=twin.id,
                )
                citations = _deep_research_citations(search_res)
                await emit(
                    "phase",
                    {
                        "phase": "sources_found",
                        "message": f"Found {len(citations)} public sources",
                        "source_count": len(citations),
                        "sources": [{"title": c["title"], "url": c["url"]} for c in citations],
                    },
                )
                await emit(
                    "phase",
                    {
                        "phase": "triaging",
                        "message": (
                            f"Evaluating {len(twin.hypotheses)} underwriting hypotheses..."
                        ),
                    },
                )

                event = _build_deep_research_event(twin, payload, queries, search_res, citations)
                db.add(event)
                await db.flush()

                triage_result = await triage_monitor_event(
                    db=db,
                    parallel=parallel,
                    settings=settings,
                    event=event,
                    model_override=model_override,
                )
                await db.commit()
                triage_committed = True

                refreshed_twin = await _load_twin_detail(db, twin.slug)
                response = DeepResearchResponse(
                    twin_slug=twin.slug,
                    event=_serialize_event(event),
                    decision=triage_result.decision,
                    agent_run_id=triage_result.agent_run.id,
                    search_result_count=len(search_res.results),
                    updated_hypotheses=len(triage_result.updated_hypothesis_ids),
                    breached_hypotheses=len(triage_result.breached_hypothesis_ids),
                    twin=refreshed_twin,
                )
                await emit("result", response.model_dump(mode="json"))
                await emit(
                    "done",
                    {
                        "agent_run_id": str(triage_result.agent_run.id),
                        "event_id": str(event.id),
                    },
                )
            except SpendCapExceededError as exc:
                logger.warning("Deep research refresh hit the Parallel spend cap")
                await emit_error("spend_cap_exceeded", str(exc), event)
            except TriageTimeoutError:
                logger.warning("Deep research triage timed out for twin '%s'", twin.slug)
                await emit_error(
                    "triage_timeout",
                    "Triage evaluation timed out. Retry the deep research refresh.",
                    event,
                )
            except httpx.HTTPError as exc:
                logger.warning("Deep research search failed for twin '%s': %s", twin.slug, exc)
                await emit_error(
                    "search_failed",
                    "Parallel search request failed. Retry the deep research refresh.",
                    event,
                )
            except asyncio.CancelledError:
                with contextlib.suppress(Exception):
                    await db.rollback()
                raise
            except Exception:
                logger.exception("Deep research stream failed for twin '%s'", twin.slug)
                await emit_error(
                    "deep_research_failed",
                    "Deep research failed due to an upstream error. Retry.",
                    event,
                    commit_failed_triage=not triage_committed,
                )
            finally:
                await queue.put(None)

        worker_task = asyncio.create_task(_worker())
        try:
            while True:
                if await request.is_disconnected():
                    worker_task.cancel()
                    break
                try:
                    chunk = await asyncio.wait_for(queue.get(), timeout=1.0)
                except TimeoutError:
                    continue
                if chunk is None:
                    break
                yield chunk
        finally:
            if not worker_task.done():
                worker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await worker_task

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
