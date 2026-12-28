"""Schemas for the 5-signal Compounding Public Alt-Data Radar."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

SignalType = Literal[
    "permits",
    "zoning",
    "sec_filings",
    "hiring_velocity",
    "cmbs_distress",
]


class RadarSignalSummary(BaseModel):
    """Summary card metrics for one of the five compounding alt-data tracks."""

    signal_type: SignalType
    label: str
    description: str
    latest_metric_name: str | None = None
    latest_value: float | None = None
    metric_unit: str | None = None
    baseline_value: float | None = None
    delta_pct: float | None = None
    snapshot_count: int = 0
    latest_market: str | None = None
    latest_source_url: str | None = None
    latest_captured_at: datetime | None = None


class RadarTimeSeriesPoint(BaseModel):
    """Chronological alt-data observation for trend charting."""

    date: str
    signal_type: SignalType
    market: str
    metric_name: str
    metric_value: float
    metric_unit: str
    delta_pct: float | None = None


class RadarSnapshotItem(BaseModel):
    """Recent alt-data snapshot row for the public signal evidence ledger."""

    id: uuid.UUID
    signal_type: str
    market: str
    metric_name: str
    metric_value: float
    metric_unit: str
    baseline_value: float | None = None
    delta_pct: float | None = None
    source_url: str | None = None
    entity_name: str | None = None
    entity_ticker: str | None = None
    captured_at: datetime


class PublicEntitySummary(BaseModel):
    """Tracked public real estate entity (REIT, developer, operator, municipality)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name: str
    entity_type: str
    ticker: str | None = None
    cik: str | None = None
    market: str
    website_url: str | None = None
    snapshot_count: int = 0


class RadarResponse(BaseModel):
    """Aggregated payload powering the 5-signal Alt-Data Radar dashboard."""

    days: int
    signal_type_filter: SignalType | None = None
    market_filter: str | None = None
    available_markets: list[str] = Field(default_factory=list)
    total_snapshots: int = 0
    signals: list[RadarSignalSummary] = Field(default_factory=list)
    series: list[RadarTimeSeriesPoint] = Field(default_factory=list)
    recent_snapshots: list[RadarSnapshotItem] = Field(default_factory=list)
    public_entities: list[PublicEntitySummary] = Field(default_factory=list)
