"""Schemas for Deal Digital Twins, hypotheses, monitors, and events."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from shadowbook.schemas.triage import TriageDecision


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


class PromoteHypothesisInput(BaseModel):
    """Initial underwriting hypothesis tracked on a newly promoted twin."""

    title: str = Field(min_length=3, max_length=255)
    description: str = Field(default="", max_length=2000)
    category: str = Field(default="market", max_length=64)
    initial_prob: float = Field(default=0.65, ge=0.0, le=1.0)
    breach_threshold: float = Field(default=0.35, ge=0.0, le=1.0)
    direction: Literal["below", "above"] = "below"
    evidence_summary: str = Field(default="", max_length=2000)


class PromoteTwinRequest(BaseModel):
    """Request payload for POST /api/twins/promote."""

    name: str = Field(min_length=2, max_length=255)
    slug: str | None = Field(default=None, max_length=128)
    asset_class: str = Field(min_length=2, max_length=64)
    market: str = Field(min_length=2, max_length=128)
    submarket: str | None = Field(default=None, max_length=128)
    thesis_summary: str = Field(min_length=5, max_length=4000)
    public_address: str | None = Field(default=None, max_length=255)
    public_source_urls: list[str] = Field(default_factory=list, max_length=25)
    is_showcase: bool = False
    hypotheses: list[PromoteHypothesisInput] = Field(default_factory=list, max_length=12)
    monitor_name: str | None = Field(default=None, max_length=255)
    monitor_query: str | None = Field(default=None, max_length=2000)
    monitor_frequency: Literal["1h", "6h", "1d", "1w"] = "1d"
    register_parallel_monitor: bool = False

    @field_validator("public_source_urls")
    @classmethod
    def validate_public_urls(cls, urls: list[str]) -> list[str]:
        cleaned: list[str] = []
        for raw in urls:
            url = raw.strip()
            if not url:
                continue
            if not (url.startswith("https://") or url.startswith("http://")):
                raise ValueError("public_source_urls must use http:// or https:// schemes.")
            cleaned.append(url)
        return cleaned


class DeepResearchRequest(BaseModel):
    """Optional parameters for POST /api/twins/{slug}/deep-research."""

    focus_prompt: str | None = Field(default=None, max_length=1000)
    search_mode: Literal["turbo", "fast", "basic", "advanced"] = "fast"
    max_results: int = Field(default=6, ge=1, le=12)


class DeepResearchResponse(BaseModel):
    """Result returned by POST /api/twins/{slug}/deep-research."""

    twin_slug: str
    event: EventSummary
    decision: TriageDecision
    agent_run_id: uuid.UUID
    search_result_count: int
    updated_hypotheses: int
    breached_hypotheses: int
    twin: TwinDetailResponse
