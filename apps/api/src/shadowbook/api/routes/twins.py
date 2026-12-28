"""Read routes for Deal Digital Twins (expanded in PR #3)."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shadowbook.db.models import Event, Hypothesis, Twin
from shadowbook.db.session import get_db
from shadowbook.schemas.twins import (
    EventSummary,
    HypothesisHistoryPoint,
    HypothesisSummary,
    MonitorSummary,
    TwinDetailResponse,
    TwinListResponse,
    TwinSummary,
)

router = APIRouter(prefix="/twins", tags=["twins"])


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


@router.get("/{slug}", response_model=TwinDetailResponse, operation_id="getTwinBySlug")
async def get_twin_by_slug(
    slug: str,
    db: AsyncSession = Depends(get_db),
) -> TwinDetailResponse:
    """Return full Deal Digital Twin detail including hypotheses, history, monitors, and events."""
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
                for pt in sorted(h.history, key=lambda item: item.recorded_at)
            ],
        )
        for h in twin.hypotheses
    ]
    monitors = [MonitorSummary.model_validate(m) for m in twin.monitors]
    events = [
        EventSummary.model_validate(e)
        for e in sorted(twin.events, key=lambda item: item.occurred_at, reverse=True)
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
