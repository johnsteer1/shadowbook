"""Read-only API routes for shareable institutional Permalink Briefs."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shadowbook.db.models import Event, Hypothesis, Twin
from shadowbook.db.session import get_db
from shadowbook.schemas.briefs import (
    BriefCitation,
    BriefEventItem,
    BriefHypothesisItem,
    PermalinkBriefResponse,
)

router = APIRouter(prefix="/briefs", tags=["briefs"])


def _as_utc(value: datetime) -> datetime:
    return value if value.tzinfo is not None else value.replace(tzinfo=UTC)


def _sanitize_http_url(url: object) -> str | None:
    if not isinstance(url, str):
        return None
    stripped = url.strip()
    parsed = urlsplit(stripped)
    if parsed.scheme in {"http", "https"} and parsed.netloc:
        return stripped
    return None


def _parse_citations(raw_citations: list[dict[str, Any]]) -> list[BriefCitation]:
    citations: list[BriefCitation] = []
    for item in raw_citations:
        if not isinstance(item, dict):
            continue
        url = _sanitize_http_url(item.get("url"))
        raw_title = item.get("title") or item.get("source") or url or "Public source disclosure"
        title = str(raw_title).strip() or "Public source disclosure"
        publisher = item.get("publisher") or item.get("domain")
        published_at = item.get("published_at") or item.get("date")
        citations.append(
            BriefCitation(
                title=title,
                url=url,
                publisher=str(publisher).strip() if publisher else None,
                published_at=str(published_at).strip() if published_at else None,
            )
        )
    return citations


def _collect_public_urls(
    twin: Twin | None,
    events: list[BriefEventItem],
) -> list[str]:
    seen: set[str] = set()
    urls: list[str] = []

    def _add(candidate: object) -> None:
        clean = _sanitize_http_url(candidate)
        if clean and clean not in seen:
            seen.add(clean)
            urls.append(clean)

    if twin is not None:
        for url in twin.public_source_urls:
            _add(url)

    for event in events:
        for citation in event.citations:
            _add(citation.url)

    return urls


def _to_brief_event(event: Event) -> BriefEventItem:
    return BriefEventItem(
        id=event.id,
        source=event.source,
        severity=event.severity,
        title=event.title,
        summary=event.summary,
        triage_status=event.triage_status,
        occurred_at=_as_utc(event.occurred_at),
        citations=_parse_citations(event.citations),
    )


def _to_brief_hypothesis(hypothesis: Hypothesis) -> BriefHypothesisItem:
    return BriefHypothesisItem(
        id=hypothesis.id,
        title=hypothesis.title,
        category=hypothesis.category,
        description=hypothesis.description,
        current_prob=round(float(hypothesis.current_prob), 4),
        breach_threshold=round(float(hypothesis.breach_threshold), 4),
        direction=hypothesis.direction,
        status=hypothesis.status,
        evidence_summary=hypothesis.evidence_summary,
        updated_at=_as_utc(hypothesis.updated_at),
    )


def _build_highlights(
    *,
    twin: Twin | None,
    focused_event: Event | None,
    hypotheses: list[BriefHypothesisItem],
    key_events: list[BriefEventItem],
    public_source_urls: list[str],
) -> list[str]:
    highlights: list[str] = []

    if focused_event is not None:
        highlights.append(
            f"Focused signal ({focused_event.severity.upper()} via {focused_event.source}): "
            f"{focused_event.title}."
        )

    breached = [h for h in hypotheses if h.status == "breached"]
    if breached:
        lead = breached[0]
        highlights.append(
            f"{len(breached)} of {len(hypotheses)} tracked hypotheses breached — "
            f"lead risk: {lead.title} ({lead.current_prob * 100:.1f}% vs "
            f"{lead.breach_threshold * 100:.1f}% threshold)."
        )
    elif hypotheses:
        lead = hypotheses[0]
        highlights.append(
            f"{len(hypotheses)} underwriting hypotheses actively monitored — "
            f"lead thesis: {lead.title} ({lead.current_prob * 100:.1f}% probability)."
        )

    if focused_event is None and key_events:
        latest_event = key_events[0]
        highlights.append(
            f"Most recent market signal ({latest_event.severity.upper()}): {latest_event.title}."
        )

    if twin is not None and twin.public_address:
        highlights.append(f"Public asset footprint: {twin.public_address} ({twin.market}).")

    highlights.append(
        f"Provenance audit: compiled exclusively from {len(public_source_urls)} verified public "
        "web/filing source links."
    )
    return highlights


async def _load_twin_with_relations(
    db: AsyncSession,
    *,
    slug: str | None = None,
    twin_id: uuid.UUID | None = None,
) -> Twin | None:
    stmt = select(Twin).options(
        selectinload(Twin.hypotheses),
        selectinload(Twin.events),
    )
    if slug is not None:
        stmt = stmt.where(Twin.slug == slug)
    elif twin_id is not None:
        stmt = stmt.where(Twin.id == twin_id)
    else:
        return None
    return (await db.execute(stmt)).scalar_one_or_none()


@router.get("/{brief_id}", response_model=PermalinkBriefResponse, operation_id="getPermalinkBrief")
async def get_permalink_brief(
    brief_id: str,
    db: AsyncSession = Depends(get_db),
) -> PermalinkBriefResponse:
    """Resolve a shareable institutional brief by Twin slug, Twin UUID, or Event UUID."""
    now = datetime.now(tz=UTC)
    candidate = brief_id.strip()
    if not candidate:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Brief identifier is empty.",
        )

    # 1. Try Twin by slug first
    twin = await _load_twin_with_relations(db, slug=candidate)
    focused_event: Event | None = None

    # 2. If not matched by slug, try parsing as UUID and check Twin.id then Event.id
    if twin is None:
        parsed_uuid: uuid.UUID | None = None
        try:
            parsed_uuid = uuid.UUID(candidate)
        except ValueError:
            parsed_uuid = None

        if parsed_uuid is not None:
            twin = await _load_twin_with_relations(db, twin_id=parsed_uuid)
            if twin is None:
                focused_event = (
                    await db.execute(select(Event).where(Event.id == parsed_uuid))
                ).scalar_one_or_none()
                if focused_event is not None and focused_event.twin_id is not None:
                    twin = await _load_twin_with_relations(db, twin_id=focused_event.twin_id)

    if twin is None and focused_event is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Brief '{brief_id}' not found.",
        )

    hypotheses = (
        sorted(
            (_to_brief_hypothesis(h) for h in twin.hypotheses),
            key=lambda item: (item.status != "breached", item.current_prob),
        )
        if twin is not None
        else []
    )

    if focused_event is not None:
        other_events = (
            [
                _to_brief_event(ev)
                for ev in sorted(
                    twin.events, key=lambda item: _as_utc(item.occurred_at), reverse=True
                )
                if ev.id != focused_event.id
            ]
            if twin is not None
            else []
        )
        key_events = [_to_brief_event(focused_event), *other_events[:9]]
        public_urls = _collect_public_urls(twin, key_events)
        highlights = _build_highlights(
            twin=twin,
            focused_event=focused_event,
            hypotheses=hypotheses,
            key_events=key_events,
            public_source_urls=public_urls,
        )
        subtitle = (
            f"Event Alert Brief · {twin.name} ({twin.market})"
            if twin is not None
            else f"Public Market Signal Brief · {focused_event.source.upper()}"
        )
        return PermalinkBriefResponse(
            brief_id=str(focused_event.id),
            resolved_kind="event",
            twin_slug=twin.slug if twin is not None else None,
            twin_id=twin.id if twin is not None else None,
            event_id=focused_event.id,
            title=focused_event.title,
            subtitle=subtitle,
            asset_class=twin.asset_class if twin is not None else "Public Market Signal",
            market=twin.market if twin is not None else "US Public Markets",
            submarket=twin.submarket if twin is not None else None,
            status=focused_event.severity,
            generated_at=now,
            thesis_summary=(
                twin.thesis_summary
                if twin is not None and twin.thesis_summary
                else focused_event.summary
            ),
            executive_highlights=highlights,
            hypotheses=hypotheses,
            key_events=key_events,
            public_source_urls=public_urls,
        )

    if twin is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Brief '{brief_id}' not found.",
        )

    key_events = [
        _to_brief_event(ev)
        for ev in sorted(twin.events, key=lambda item: _as_utc(item.occurred_at), reverse=True)[:12]
    ]
    public_urls = _collect_public_urls(twin, key_events)
    highlights = _build_highlights(
        twin=twin,
        focused_event=None,
        hypotheses=hypotheses,
        key_events=key_events,
        public_source_urls=public_urls,
    )
    location = f"{twin.market} · {twin.submarket}" if twin.submarket else twin.market
    return PermalinkBriefResponse(
        brief_id=twin.slug,
        resolved_kind="twin",
        twin_slug=twin.slug,
        twin_id=twin.id,
        event_id=None,
        title=twin.name,
        subtitle=f"Deal Digital Twin Executive Brief · {twin.asset_class} · {location}",
        asset_class=twin.asset_class,
        market=twin.market,
        submarket=twin.submarket,
        status=twin.status,
        generated_at=now,
        thesis_summary=twin.thesis_summary,
        executive_highlights=highlights,
        hypotheses=hypotheses,
        key_events=key_events,
        public_source_urls=public_urls,
    )
