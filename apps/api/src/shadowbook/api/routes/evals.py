"""Read-only API routes for Live Unit Economics & Calibration Console."""

from __future__ import annotations

from collections import defaultdict
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.config import Settings, get_settings
from shadowbook.db.models import AgentRun, ApiUsageLedger, Feedback
from shadowbook.db.session import get_db
from shadowbook.schemas.evals import (
    AgentMetrics,
    AgentRunSummary,
    CalibrationMetrics,
    DailySpendPoint,
    EvalsSummaryResponse,
    FeedbackNoteItem,
    FeedbackRatingCounts,
    SpendMetrics,
)

router = APIRouter(prefix="/evals", tags=["evals"])


def _as_utc(value: datetime) -> datetime:
    return value.astimezone(UTC) if value.tzinfo is not None else value.replace(tzinfo=UTC)


@router.get("/summary", response_model=EvalsSummaryResponse, operation_id="getEvalsSummary")
async def get_evals_summary(
    days: int = Query(
        default=30,
        ge=1,
        le=365,
        description="Lookback window in days for spend, agent runs, and feedback.",
    ),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> EvalsSummaryResponse:
    """Compute live API unit economics, agent execution metrics, and calibration scores."""
    now = datetime.now(tz=UTC)
    cutoff = now - timedelta(days=days)
    cutoff_24h = now - timedelta(hours=24)

    # 1. API Usage Ledger metrics (spend, latency, errors, daily breakdown, 24h Parallel spend)
    ledger_rows = list(
        (
            await db.execute(
                select(ApiUsageLedger)
                .where(
                    ApiUsageLedger.recorded_at >= cutoff,
                    ApiUsageLedger.service != "auth_unlock_fail",
                )
                .order_by(ApiUsageLedger.recorded_at.asc())
            )
        )
        .scalars()
        .all()
    )

    parallel_24h_rows = list(
        (
            await db.execute(
                select(ApiUsageLedger.estimated_cost_usd).where(
                    ApiUsageLedger.service == "parallel",
                    ApiUsageLedger.service != "auth_unlock_fail",
                    ApiUsageLedger.recorded_at >= cutoff_24h,
                )
            )
        )
        .scalars()
        .all()
    )
    parallel_spend_24h = round(sum(float(cost) for cost in parallel_24h_rows), 6)

    total_spend = 0.0
    parallel_spend = 0.0
    openrouter_spend = 0.0
    other_spend = 0.0
    total_latency = 0
    error_count = 0

    daily_buckets: dict[str, dict[str, float | int]] = defaultdict(
        lambda: {"parallel": 0.0, "openrouter": 0.0, "other": 0.0, "calls": 0}
    )

    for entry in ledger_rows:
        cost = float(entry.estimated_cost_usd)
        service_key = entry.service.lower()
        day_key = _as_utc(entry.recorded_at).date().isoformat()
        bucket = daily_buckets[day_key]

        total_spend += cost
        total_latency += int(entry.latency_ms)
        is_transport_failure = (entry.metadata_json or {}).get("state") == "failed"
        if entry.status_code >= 400 or is_transport_failure:
            error_count += 1

        if service_key == "parallel":
            parallel_spend += cost
            bucket["parallel"] = float(bucket["parallel"]) + cost
        elif service_key == "openrouter":
            openrouter_spend += cost
            bucket["openrouter"] = float(bucket["openrouter"]) + cost
        else:
            other_spend += cost
            bucket["other"] = float(bucket["other"]) + cost

        bucket["calls"] = int(bucket["calls"]) + 1

    total_calls = len(ledger_rows)
    avg_latency_ms = round(total_latency / total_calls, 1) if total_calls > 0 else 0.0
    error_rate_pct = round((error_count / total_calls) * 100.0, 2) if total_calls > 0 else 0.0

    daily_cap = float(settings.parallel_daily_spend_cap_usd)
    cap_utilization_pct = (
        round((parallel_spend_24h / daily_cap) * 100.0, 2) if daily_cap > 0 else 0.0
    )

    daily_spend = [
        DailySpendPoint(
            date=day_key,
            parallel_usd=round(float(vals["parallel"]), 6),
            openrouter_usd=round(float(vals["openrouter"]), 6),
            other_usd=round(float(vals["other"]), 6),
            total_usd=round(
                float(vals["parallel"]) + float(vals["openrouter"]) + float(vals["other"]), 6
            ),
            calls=int(vals["calls"]),
        )
        for day_key, vals in sorted(daily_buckets.items())
    ]

    spend_metrics = SpendMetrics(
        total_spend_usd=round(total_spend, 6),
        parallel_spend_usd=round(parallel_spend, 6),
        openrouter_spend_usd=round(openrouter_spend, 6),
        other_spend_usd=round(other_spend, 6),
        parallel_spend_24h_usd=parallel_spend_24h,
        parallel_daily_spend_cap_usd=round(daily_cap, 2),
        parallel_cap_utilization_pct=cap_utilization_pct,
        total_calls=total_calls,
        avg_latency_ms=avg_latency_ms,
        error_count=error_count,
        error_rate_pct=error_rate_pct,
        daily_spend=daily_spend,
    )

    # 2. Agent execution metrics (select explicit columns to avoid loading huge messages_json)
    run_rows = (
        await db.execute(
            select(
                AgentRun.id,
                AgentRun.twin_id,
                AgentRun.event_id,
                AgentRun.agent_name,
                AgentRun.model_name,
                AgentRun.status,
                AgentRun.input_summary,
                AgentRun.input_tokens,
                AgentRun.output_tokens,
                AgentRun.estimated_cost_usd,
                AgentRun.latency_ms,
                AgentRun.error_message,
                AgentRun.started_at,
                AgentRun.completed_at,
            )
            .where(AgentRun.started_at >= cutoff)
            .order_by(desc(AgentRun.started_at))
        )
    ).all()

    total_runs = len(run_rows)
    completed_runs = sum(1 for row in run_rows if row.status in {"completed", "succeeded"})
    failed_runs = sum(1 for row in run_rows if row.status in {"failed", "error"})
    finished_runs = completed_runs + failed_runs
    success_rate_pct = (
        round((completed_runs / finished_runs) * 100.0, 2) if finished_runs > 0 else 0.0
    )
    avg_cost_per_run = (
        round(sum(float(row.estimated_cost_usd) for row in run_rows) / total_runs, 6)
        if total_runs > 0
        else 0.0
    )
    avg_input_tokens = (
        round(sum(int(row.input_tokens) for row in run_rows) / total_runs, 1)
        if total_runs > 0
        else 0.0
    )
    avg_output_tokens = (
        round(sum(int(row.output_tokens) for row in run_rows) / total_runs, 1)
        if total_runs > 0
        else 0.0
    )
    avg_run_latency_ms = (
        round(sum(int(row.latency_ms) for row in run_rows) / total_runs, 1)
        if total_runs > 0
        else 0.0
    )

    recent_runs = [
        AgentRunSummary(
            id=row.id,
            twin_id=row.twin_id,
            event_id=row.event_id,
            agent_name=row.agent_name,
            model_name=row.model_name,
            status=row.status,
            input_summary=row.input_summary,
            input_tokens=int(row.input_tokens),
            output_tokens=int(row.output_tokens),
            estimated_cost_usd=round(float(row.estimated_cost_usd), 6),
            latency_ms=int(row.latency_ms),
            error_message=row.error_message,
            started_at=_as_utc(row.started_at),
            completed_at=_as_utc(row.completed_at) if row.completed_at else None,
        )
        for row in run_rows[:25]
    ]

    agent_metrics = AgentMetrics(
        total_runs=total_runs,
        completed_runs=completed_runs,
        failed_runs=failed_runs,
        success_rate_pct=success_rate_pct,
        avg_cost_per_run_usd=avg_cost_per_run,
        avg_input_tokens=avg_input_tokens,
        avg_output_tokens=avg_output_tokens,
        avg_total_tokens=round(avg_input_tokens + avg_output_tokens, 1),
        avg_latency_ms=avg_run_latency_ms,
        recent_runs=recent_runs,
    )

    # 3. Calibration metrics from human feedback
    feedback_rows = list(
        (
            await db.execute(
                select(Feedback)
                .where(Feedback.created_at >= cutoff)
                .order_by(desc(Feedback.created_at))
            )
        )
        .scalars()
        .all()
    )

    counts = FeedbackRatingCounts()
    for fb in feedback_rows:
        rating_key = fb.rating.lower().strip()
        if rating_key == "useful":
            counts.useful += 1
        elif rating_key == "critical_catch":
            counts.critical_catch += 1
        elif rating_key == "noise":
            counts.noise += 1
        elif rating_key == "inaccurate":
            counts.inaccurate += 1
        else:
            counts.other += 1

    positive_count = counts.useful + counts.critical_catch
    negative_count = counts.noise + counts.inaccurate
    classified_count = positive_count + negative_count

    precision_pct = (
        round((positive_count / classified_count) * 100.0, 2) if classified_count > 0 else None
    )
    if classified_count == 0:
        snr: float | None = None
    elif negative_count == 0:
        snr = float(positive_count)
    else:
        snr = round(positive_count / negative_count, 2)

    recent_feedback = [
        FeedbackNoteItem(
            id=fb.id,
            twin_id=fb.twin_id,
            event_id=fb.event_id,
            agent_run_id=fb.agent_run_id,
            rating=fb.rating,
            comment=fb.comment,
            channel=fb.channel,
            actor_label=fb.actor_label,
            created_at=_as_utc(fb.created_at),
        )
        for fb in feedback_rows[:20]
    ]

    calibration_metrics = CalibrationMetrics(
        total_feedback=len(feedback_rows),
        counts_by_rating=counts,
        precision_pct=precision_pct,
        signal_to_noise_ratio=snr,
        recent_feedback=recent_feedback,
    )

    return EvalsSummaryResponse(
        days=days,
        generated_at=now,
        spend=spend_metrics,
        agents=agent_metrics,
        calibration=calibration_metrics,
    )
