"""Schemas for Deal Digital Twins, hypotheses, monitors, and events."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class HypothesisHistoryPoint(BaseModel):
    """Point-in-time probability update for a hypothesis."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    event_id: uuid.UUID | None = None
    previous_prob: float
    new_prob: float
    delta: float
    rationale: str
    citations: list[dict[str, Any]] = Field(default_factory=list)
    recorded_at: datetime


class HypothesisSummary(BaseModel):
    """Hypothesis card with current probability and breach threshold."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID
    title: str
    description: str
    category: str
    current_prob: float
    breach_threshold: float
    direction: str
    status: str
    evidence_summary: str
    updated_at: datetime
    history: list[HypothesisHistoryPoint] = Field(default_factory=list)


class MonitorSummary(BaseModel):
    """Active Parallel monitor attached to a twin."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID
    parallel_monitor_id: str | None = None
    name: str
    query: str
    monitor_type: str
    frequency: str
    status: str
    last_triggered_at: datetime | None = None


class EventSummary(BaseModel):
    """Market signal or alert event on a twin timeline."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID | None = None
    monitor_id: uuid.UUID | None = None
    source: str
    severity: str
    title: str
    summary: str
    citations: list[dict[str, Any]] = Field(default_factory=list)
    triage_status: str
    occurred_at: datetime


class TwinSummary(BaseModel):
    """Compact representation of a Deal Digital Twin for gallery listings."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name: str
    asset_class: str
    market: str
    submarket: str | None = None
    status: str
    is_showcase: bool
    thesis_summary: str
    public_address: str | None = None
    hypothesis_count: int = 0
    breached_count: int = 0
    event_count: int = 0
    updated_at: datetime


class TwinListResponse(BaseModel):
    """Paginated/filtered list of Deal Digital Twins."""

    items: list[TwinSummary]
    total: int


class TwinDetailResponse(BaseModel):
    """Full Deal Digital Twin workspace payload."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name: str
    asset_class: str
    market: str
    submarket: str | None = None
    status: str
    is_showcase: bool
    thesis_summary: str
    public_address: str | None = None
    public_source_urls: list[str] = Field(default_factory=list)
    metadata_json: dict[str, Any] = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime
    hypotheses: list[HypothesisSummary] = Field(default_factory=list)
    monitors: list[MonitorSummary] = Field(default_factory=list)
    events: list[EventSummary] = Field(default_factory=list)
