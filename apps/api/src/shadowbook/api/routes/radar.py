"""Read-only API routes for the 5-signal Compounding Public Alt-Data Radar."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, Query
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.db.models import AltDataSnapshot, PublicEntity
from shadowbook.db.session import get_db
from shadowbook.schemas.radar import (
    PublicEntitySummary,
    RadarResponse,
    RadarSignalSummary,
    RadarSnapshotItem,
    RadarTimeSeriesPoint,
    SignalType,
)

router = APIRouter(prefix="/radar", tags=["radar"])

SIGNAL_TRACKS: tuple[tuple[SignalType, str, str], ...] = (
    (
        "permits",
        "Municipal Building & Logistics Permits",
        "Industrial, multifamily, and logistics permit issuance velocity from municipal portals.",
    ),
    (
        "zoning",
        "Zoning & Entitlement Filings",
        "Planning board variances, rezoning petitions, and site plan approvals.",
    ),
    (
        "sec_filings",
        "REIT 10-K / 8-K Public Disclosures",
        "EDGAR filings tracking occupancy, same-store NOI, capex, and debt maturities.",
    ),
    (
        "hiring_velocity",
        "Operator & Tenant Hiring Velocity",
        "Public job posting velocity across regional property operators and anchor tenants.",
    ),
    (
        "cmbs_distress",
        "CMBS Special Servicing & Delinquency",
        "Public CMBS remittance reports, watchlist transfers, and maturity defaults.",
    ),
)

SIGNAL_TYPE_MAP: dict[str, SignalType] = {track[0]: track[0] for track in SIGNAL_TRACKS}


def _as_utc(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _sanitize_http_url(url: str | None) -> str | None:
    if not url:
        return None
    stripped = url.strip()
    parsed = urlsplit(stripped)
    if parsed.scheme in {"http", "https"} and parsed.netloc:
        return stripped
    return None


def _compute_delta_pct(snapshot: AltDataSnapshot) -> float | None:
    if snapshot.delta_pct is not None:
        return round(snapshot.delta_pct, 2)
    if snapshot.baseline_value is not None and snapshot.baseline_value != 0:
        return round(
            ((snapshot.metric_value - snapshot.baseline_value) / abs(snapshot.baseline_value))
            * 100.0,
            2,
        )
    return None


@router.get("", response_model=RadarResponse, operation_id="getRadarOverview")
async def get_radar_overview(
    signal_type: SignalType | None = Query(
        default=None,
        description="Optional filter for one of the 5 compounding alt-data tracks.",
    ),
    market: str | None = Query(
        default=None,
        description="Optional exact market name filter.",
    ),
    days: int = Query(
        default=90,
        ge=1,
        le=365,
        description="Lookback window in days for alt-data snapshots.",
    ),
    db: AsyncSession = Depends(get_db),
) -> RadarResponse:
    """Aggregate the 5 compounding public alt-data signal tracks and tracked public entities."""
    cutoff = datetime.now(tz=UTC) - timedelta(days=days)
    normalized_market = market.strip() if market and market.strip() else None

    # Fetch distinct markets across snapshots and entities so UI filter options stay complete.
    snapshot_markets_result = await db.execute(select(AltDataSnapshot.market).distinct())
    entity_markets_result = await db.execute(select(PublicEntity.market).distinct())
    available_markets = sorted(
        {
            *(m for m in snapshot_markets_result.scalars().all() if m),
            *(m for m in entity_markets_result.scalars().all() if m),
        }
    )

    # Fetch all snapshots within the time window (and optional market filter) for track summaries.
    base_stmt = (
        select(AltDataSnapshot)
        .where(AltDataSnapshot.captured_at >= cutoff)
        .order_by(desc(AltDataSnapshot.captured_at))
    )
    if normalized_market is not None:
        base_stmt = base_stmt.where(AltDataSnapshot.market == normalized_market)

    window_snapshots = list((await db.execute(base_stmt)).scalars().all())

    # Group snapshots by signal_type (window_snapshots is already ordered captured_at DESC).
    by_signal: dict[str, list[AltDataSnapshot]] = {track[0]: [] for track in SIGNAL_TRACKS}
    for snap in window_snapshots:
        if snap.signal_type in by_signal:
            by_signal[snap.signal_type].append(snap)

    signals: list[RadarSignalSummary] = []
    for track_key, label, description in SIGNAL_TRACKS:
        track_snaps = by_signal[track_key]
        latest = track_snaps[0] if track_snaps else None
        signals.append(
            RadarSignalSummary(
                signal_type=track_key,
                label=label,
                description=description,
                latest_metric_name=latest.metric_name if latest else None,
                latest_value=round(latest.metric_value, 4) if latest else None,
                metric_unit=latest.metric_unit if latest else None,
                baseline_value=(
                    round(latest.baseline_value, 4)
                    if latest and latest.baseline_value is not None
                    else None
                ),
                delta_pct=_compute_delta_pct(latest) if latest else None,
                snapshot_count=len(track_snaps),
                latest_market=latest.market if latest else None,
                latest_source_url=_sanitize_http_url(latest.source_url) if latest else None,
                latest_captured_at=_as_utc(latest.captured_at) if latest else None,
            )
        )

    # Apply signal_type filter for chart series and recent snapshot ledger.
    filtered_snapshots = (
        [s for s in window_snapshots if s.signal_type == signal_type]
        if signal_type is not None
        else window_snapshots
    )

    # Fetch tracked public entities and snapshot counts per entity.
    entity_stmt = select(PublicEntity).order_by(PublicEntity.name.asc())
    if normalized_market is not None:
        entity_stmt = entity_stmt.where(PublicEntity.market == normalized_market)
    entities = list((await db.execute(entity_stmt)).scalars().all())

    entity_lookup: dict[object, PublicEntity] = {entity.id: entity for entity in entities}
    missing_entity_ids = {
        snap.entity_id
        for snap in filtered_snapshots
        if snap.entity_id is not None and snap.entity_id not in entity_lookup
    }
    if missing_entity_ids:
        extra_entities = (
            (await db.execute(select(PublicEntity).where(PublicEntity.id.in_(missing_entity_ids))))
            .scalars()
            .all()
        )
        for entity in extra_entities:
            entity_lookup[entity.id] = entity

    entity_counts: dict[object, int] = {}
    if entities:
        entity_ids = [entity.id for entity in entities]
        count_stmt = (
            select(AltDataSnapshot.entity_id, func.count(AltDataSnapshot.id))
            .where(
                AltDataSnapshot.entity_id.in_(entity_ids),
                AltDataSnapshot.captured_at >= cutoff,
            )
            .group_by(AltDataSnapshot.entity_id)
        )
        if normalized_market is not None:
            count_stmt = count_stmt.where(AltDataSnapshot.market == normalized_market)
        if signal_type is not None:
            count_stmt = count_stmt.where(AltDataSnapshot.signal_type == signal_type)
        count_rows = (await db.execute(count_stmt)).all()
        entity_counts = {row[0]: int(row[1]) for row in count_rows}

    # Build chronological time-series points for charts (ascending by captured_at).
    series: list[RadarTimeSeriesPoint] = []
    for snap in reversed(filtered_snapshots):
        series_signal = SIGNAL_TYPE_MAP.get(snap.signal_type)
        if series_signal is None:
            continue
        series.append(
            RadarTimeSeriesPoint(
                date=_as_utc(snap.captured_at).date().isoformat(),
                signal_type=series_signal,
                market=snap.market,
                metric_name=snap.metric_name,
                metric_value=round(snap.metric_value, 4),
                metric_unit=snap.metric_unit,
                delta_pct=_compute_delta_pct(snap),
            )
        )

    recent_snapshots: list[RadarSnapshotItem] = []
    for snap in filtered_snapshots[:50]:
        linked_entity = entity_lookup.get(snap.entity_id) if snap.entity_id else None
        recent_snapshots.append(
            RadarSnapshotItem(
                id=snap.id,
                signal_type=snap.signal_type,
                market=snap.market,
                metric_name=snap.metric_name,
                metric_value=round(snap.metric_value, 4),
                metric_unit=snap.metric_unit,
                baseline_value=(
                    round(snap.baseline_value, 4) if snap.baseline_value is not None else None
                ),
                delta_pct=_compute_delta_pct(snap),
                source_url=_sanitize_http_url(snap.source_url),
                entity_name=linked_entity.name if linked_entity else None,
                entity_ticker=linked_entity.ticker if linked_entity else None,
                captured_at=_as_utc(snap.captured_at),
            )
        )

    public_entities = [
        PublicEntitySummary(
            id=entity.id,
            slug=entity.slug,
            name=entity.name,
            entity_type=entity.entity_type,
            ticker=entity.ticker,
            cik=entity.cik,
            market=entity.market,
            website_url=_sanitize_http_url(entity.website_url),
            snapshot_count=entity_counts.get(entity.id, 0),
        )
        for entity in entities
    ]

    return RadarResponse(
        days=days,
        signal_type_filter=signal_type,
        market_filter=normalized_market,
        available_markets=available_markets,
        total_snapshots=len(filtered_snapshots),
        signals=signals,
        series=series,
        recent_snapshots=recent_snapshots,
        public_entities=public_entities,
    )
