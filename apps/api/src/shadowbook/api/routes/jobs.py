"""Scheduled job routes (daily-digest and radar-refresh) for Cloud Scheduler / Cloud Tasks."""

from __future__ import annotations

import hmac
from datetime import UTC, datetime, timedelta

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.api.auth import is_request_unlocked
from shadowbook.channels.graph_mail import GraphMailAdapter
from shadowbook.channels.teams import TeamsAdapter
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import (
    AltDataSnapshot,
    ApiUsageLedger,
    Event,
    Hypothesis,
    Subscription,
    Twin,
)
from shadowbook.db.session import get_db
from shadowbook.schemas.channels import (
    DeliveryResult,
    DigestAlertItem,
    JobExecutionResponse,
    RadarRefreshResponse,
    SignalFreshnessSummary,
)

router = APIRouter(prefix="/jobs", tags=["jobs"])

CANONICAL_SIGNAL_TRACKS: tuple[str, ...] = (
    "permits",
    "zoning",
    "sec_filings",
    "hiring_velocity",
    "cmbs_distress",
)


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


async def require_job_auth(
    request: Request,
    settings: Settings = Depends(get_settings),
) -> None:
    """Authorize scheduled jobs via X-Webhook-Secret header OR signed shadowbook_access cookie."""
    expected_secret = settings.webhook_secret.strip()
    provided_secret = request.headers.get("x-webhook-secret")
    if (
        expected_secret
        and provided_secret
        and hmac.compare_digest(
            provided_secret.strip().encode("utf-8"),
            expected_secret.encode("utf-8"),
        )
    ):
        return

    if settings.app_access_code.strip() and is_request_unlocked(request, settings):
        return

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=(
            "Scheduled job requires a valid X-Webhook-Secret header or Shadowbook access cookie."
        ),
    )


@router.post(
    "/daily-digest",
    response_model=JobExecutionResponse,
    operation_id="runDailyDigestJob",
    dependencies=[Depends(require_job_auth)],
)
async def run_daily_digest_job(
    lookback_hours: int = Query(default=24, ge=1, le=168),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> JobExecutionResponse:
    """Gather active twins, breached hypotheses, and recent alerts and dispatch digests.

    Safely operates in dry-run mode when Azure Graph or Teams webhook env vars are unset.
    """
    now = datetime.now(tz=UTC)
    cutoff = now - timedelta(hours=lookback_hours)

    active_twins = list(
        (
            await db.execute(
                select(Twin).where(Twin.status == "active").order_by(desc(Twin.updated_at))
            )
        )
        .scalars()
        .all()
    )
    twins_by_id = {twin.id: twin for twin in active_twins}

    breached_rows = (
        await db.execute(
            select(Hypothesis, Twin)
            .join(Twin, Hypothesis.twin_id == Twin.id)
            .where(Hypothesis.status == "breached")
            .order_by(desc(Hypothesis.updated_at))
            .limit(20)
        )
    ).all()

    recent_events = list(
        (
            await db.execute(
                select(Event)
                .where(Event.occurred_at >= cutoff)
                .order_by(desc(Event.occurred_at))
                .limit(20)
            )
        )
        .scalars()
        .all()
    )

    active_subs = list(
        (
            await db.execute(
                select(Subscription)
                .where(Subscription.active.is_(True))
                .order_by(Subscription.created_at)
            )
        )
        .scalars()
        .all()
    )

    digest_items: list[DigestAlertItem] = []
    for hyp, twin in breached_rows:
        digest_items.append(
            DigestAlertItem(
                twin_id=twin.id,
                twin_slug=twin.slug,
                twin_name=twin.name,
                severity="critical",
                title=f"Hypothesis Breached: {hyp.title}",
                summary=hyp.evidence_summary or hyp.description or hyp.title,
                hypothesis_facts=[
                    {"title": "Category", "value": hyp.category},
                    {
                        "title": "Probability",
                        "value": (
                            f"{hyp.current_prob:.0%} "
                            f"(threshold {hyp.direction} {hyp.breach_threshold:.0%})"
                        ),
                    },
                    {"title": "Market", "value": twin.market},
                ],
            )
        )

    for event in recent_events:
        linked_twin = twins_by_id.get(event.twin_id) if event.twin_id is not None else None
        if linked_twin is None and event.twin_id is not None:
            linked_twin = await db.get(Twin, event.twin_id)
        digest_items.append(
            DigestAlertItem(
                twin_id=linked_twin.id if linked_twin else event.twin_id,
                twin_slug=linked_twin.slug if linked_twin else None,
                twin_name=linked_twin.name if linked_twin else "Portfolio Watchlist",
                event_id=event.id,
                severity=event.severity,
                title=event.title,
                summary=event.summary or event.title,
                hypothesis_facts=[
                    {"title": "Source", "value": event.source},
                    {"title": "Triage Status", "value": event.triage_status},
                ],
            )
        )

    email_targets = [sub.target for sub in active_subs if sub.channel == "email" and sub.target]
    if not email_targets:
        default_email = settings.graph_mailbox_address.strip() or "digest-preview@shadowbook.local"
        email_targets = [default_email]

    teams_subs = [sub for sub in active_subs if sub.channel == "teams" and sub.target]

    subject = (
        f"Shadowbook Daily Digest — {len(active_twins)} Active Twins, "
        f"{len(breached_rows)} Breached, {len(recent_events)} Recent Alerts"
    )

    deliveries: list[DeliveryResult] = []
    async with GraphMailAdapter(settings) as mail_adapter:
        try:
            email_result = await mail_adapter.send_daily_digest(
                to_recipients=email_targets,
                subject=subject,
                items=digest_items[:10],
                active_twins_count=len(active_twins),
                breached_hypotheses_count=len(breached_rows),
                recent_alerts_count=len(recent_events),
            )
        except (httpx.HTTPError, ValueError, RuntimeError) as exc:
            status_code = (
                exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
            )
            email_result = DeliveryResult(
                channel="email",
                mode="live" if mail_adapter.is_configured else "dry_run",
                delivered=False,
                target=", ".join(email_targets),
                status_code=status_code,
                subject=subject,
                detail=f"Microsoft Graph delivery failed: {type(exc).__name__}",
            )
        deliveries.append(email_result)

    lead_item = (
        digest_items[0]
        if digest_items
        else DigestAlertItem(
            twin_name="Shadowbook Portfolio",
            severity="info",
            title="Daily Portfolio Monitoring Summary",
            summary=(
                f"Monitoring {len(active_twins)} active Deal Digital Twins with "
                "no breached hypotheses in the current window."
            ),
            hypothesis_facts=[
                {"title": "Active Twins", "value": str(len(active_twins))},
                {"title": "Breached Hypotheses", "value": str(len(breached_rows))},
                {"title": "Recent Alerts", "value": str(len(recent_events))},
            ],
        )
    )

    async with TeamsAdapter(settings) as teams_adapter:
        teams_targets: list[tuple[str | None, str]] = (
            [(sub.target, f"teams-subscription:{sub.id}") for sub in teams_subs]
            if teams_subs
            else [(None, "teams-default")]
        )
        for webhook_override, target_label in teams_targets:
            try:
                teams_result = await teams_adapter.send_alert_card(
                    twin_name=lead_item.twin_name,
                    severity=lead_item.severity,
                    headline=lead_item.title,
                    summary=lead_item.summary,
                    hypothesis_facts=lead_item.hypothesis_facts,
                    twin_id=lead_item.twin_id,
                    twin_slug=lead_item.twin_slug,
                    event_id=lead_item.event_id,
                    webhook_url=webhook_override,
                    target_label=target_label,
                )
            except (httpx.HTTPError, ValueError, RuntimeError) as exc:
                status_code = (
                    exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
                )
                teams_result = DeliveryResult(
                    channel="teams",
                    mode="live" if teams_adapter.is_configured else "dry_run",
                    delivered=False,
                    target=target_label,
                    status_code=status_code,
                    detail=f"Microsoft Teams delivery failed: {type(exc).__name__}",
                )
            deliveries.append(teams_result)

    all_dry_run = all(d.mode == "dry_run" for d in deliveries)
    mode_label = "dry-run" if all_dry_run else "live"
    return JobExecutionResponse(
        job_name="daily_digest",
        status="completed",
        dry_run=all_dry_run,
        executed_at=now,
        active_twins_count=len(active_twins),
        breached_hypotheses_count=len(breached_rows),
        recent_alerts_count=len(recent_events),
        deliveries=deliveries,
        summary=(
            f"Daily digest completed in {mode_label} mode across {len(deliveries)} channel(s): "
            f"{len(active_twins)} active twins, {len(breached_rows)} breached hypotheses, "
            f"{len(recent_events)} recent alerts."
        ),
    )


@router.post(
    "/radar-refresh",
    response_model=RadarRefreshResponse,
    operation_id="runRadarRefreshJob",
    dependencies=[Depends(require_job_auth)],
)
async def run_radar_refresh_job(
    stale_after_hours: int = Query(default=24, ge=1, le=720),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> RadarRefreshResponse:
    """Summarize alt-data freshness per signal type and check 24h Parallel spend headroom."""
    now = datetime.now(tz=UTC)
    spend_cutoff = now - timedelta(hours=24)

    rows = (
        await db.execute(
            select(
                AltDataSnapshot.signal_type,
                func.count(AltDataSnapshot.id),
                func.count(func.distinct(AltDataSnapshot.market)),
                func.max(AltDataSnapshot.captured_at),
            )
            .group_by(AltDataSnapshot.signal_type)
            .order_by(AltDataSnapshot.signal_type)
        )
    ).all()

    by_signal: dict[str, tuple[int, int, datetime | None]] = {
        str(signal_type): (int(snap_count or 0), int(market_count or 0), latest_ts)
        for signal_type, snap_count, market_count, latest_ts in rows
    }
    extra_signals = sorted(sig for sig in by_signal if sig not in CANONICAL_SIGNAL_TRACKS)
    ordered_signals = [*CANONICAL_SIGNAL_TRACKS, *extra_signals]

    freshness: list[SignalFreshnessSummary] = []
    stale_signals: list[str] = []
    total_snapshots = 0

    for signal_type in ordered_signals:
        count_int, markets_int, latest_ts = by_signal.get(signal_type, (0, 0, None))
        total_snapshots += count_int

        latest_utc: datetime | None = None
        age_hours: float | None = None
        if latest_ts is not None:
            latest_utc = _ensure_utc(latest_ts)
            age_hours = round(max(0.0, (now - latest_utc).total_seconds() / 3600.0), 2)

        is_stale = age_hours is None or age_hours > float(stale_after_hours)
        if is_stale:
            stale_signals.append(signal_type)

        freshness.append(
            SignalFreshnessSummary(
                signal_type=signal_type,
                snapshot_count=count_int,
                markets_covered=markets_int,
                latest_captured_at=latest_utc,
                age_hours=age_hours,
                is_stale=is_stale,
            )
        )

    spent_24h = float(
        (
            await db.scalar(
                select(func.coalesce(func.sum(ApiUsageLedger.estimated_cost_usd), 0.0)).where(
                    ApiUsageLedger.service == "parallel",
                    ApiUsageLedger.recorded_at >= spend_cutoff,
                )
            )
        )
        or 0.0
    )
    daily_cap = float(settings.parallel_daily_spend_cap_usd)
    if daily_cap > 0:
        headroom = round(max(0.0, daily_cap - spent_24h), 4)
        can_run_refresh = headroom > 0.0
    else:
        headroom = 0.0
        can_run_refresh = True

    return RadarRefreshResponse(
        job_name="radar_refresh",
        status="completed",
        executed_at=now,
        total_snapshots=total_snapshots,
        signal_freshness=freshness,
        stale_signal_types=stale_signals,
        parallel_spend_24h_usd=round(spent_24h, 4),
        parallel_daily_cap_usd=round(daily_cap, 4),
        parallel_headroom_usd=headroom,
        can_run_refresh=can_run_refresh,
        summary=(
            f"Evaluated {len(freshness)} signal type(s) ({total_snapshots} snapshots, "
            f"{len(stale_signals)} stale). 24h Parallel spend: ${spent_24h:.4f} / "
            f"${daily_cap:.2f} (headroom ${headroom:.4f})."
        ),
    )
