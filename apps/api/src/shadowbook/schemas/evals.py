"""Schemas for the Live Unit Economics & Calibration Console."""

from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class DailySpendPoint(BaseModel):
    """Daily aggregated API spend broken down by service."""

    date: str
    parallel_usd: float = 0.0
    openrouter_usd: float = 0.0
    other_usd: float = 0.0
    total_usd: float = 0.0
    calls: int = 0


class SpendMetrics(BaseModel):
    """Live API unit economics computed from api_usage_ledger."""

    total_spend_usd: float = 0.0
    parallel_spend_usd: float = 0.0
    openrouter_spend_usd: float = 0.0
    other_spend_usd: float = 0.0
    parallel_spend_24h_usd: float = 0.0
    parallel_daily_spend_cap_usd: float = 0.0
    parallel_cap_utilization_pct: float = 0.0
    total_calls: int = 0
    avg_latency_ms: float = 0.0
    error_count: int = 0
    error_rate_pct: float = 0.0
    daily_spend: list[DailySpendPoint] = Field(default_factory=list)


class AgentRunSummary(BaseModel):
    """Compact summary of an agent execution run without raw message history."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_name: str
    model_name: str
    status: str
    input_summary: str
    input_tokens: int = 0
    output_tokens: int = 0
    estimated_cost_usd: float = 0.0
    latency_ms: int = 0
    error_message: str | None = None
    started_at: datetime
    completed_at: datetime | None = None


class AgentMetrics(BaseModel):
    """Aggregated Pydantic AI agent execution statistics."""

    total_runs: int = 0
    completed_runs: int = 0
    failed_runs: int = 0
    success_rate_pct: float = 0.0
    avg_cost_per_run_usd: float = 0.0
    avg_input_tokens: float = 0.0
    avg_output_tokens: float = 0.0
    avg_total_tokens: float = 0.0
    avg_latency_ms: float = 0.0
    recent_runs: list[AgentRunSummary] = Field(default_factory=list)


class FeedbackRatingCounts(BaseModel):
    """Counts of human calibration ratings across standard buckets."""

    useful: int = 0
    critical_catch: int = 0
    noise: int = 0
    inaccurate: int = 0
    other: int = 0


class FeedbackNoteItem(BaseModel):
    """Recent human calibration note for alert/brief quality review."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
    rating: str
    comment: str | None = None
    channel: str
    actor_label: str | None = None
    created_at: datetime


class CalibrationMetrics(BaseModel):
    """Human-in-the-loop signal calibration metrics."""

    total_feedback: int = 0
    counts_by_rating: FeedbackRatingCounts = Field(default_factory=FeedbackRatingCounts)
    precision_pct: float | None = None
    signal_to_noise_ratio: float | None = None
    recent_feedback: list[FeedbackNoteItem] = Field(default_factory=list)


class EvalsSummaryResponse(BaseModel):
    """Complete live unit economics and calibration console response."""

    days: int
    generated_at: datetime
    spend: SpendMetrics
    agents: AgentMetrics
    calibration: CalibrationMetrics
