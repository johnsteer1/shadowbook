"""Shadowbook 11-table SQLAlchemy 2.0 async ORM schema."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from shadowbook.db.base import Base, JSONType, utcnow


class Twin(Base):
    """Real estate Deal Digital Twin built exclusively from public data."""

    __tablename__ = "twins"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    asset_class: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    market: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    submarket: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", index=True)
    is_showcase: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    thesis_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    public_address: Mapped[str | None] = mapped_column(String(255), nullable=True)
    public_source_urls: Mapped[list[str]] = mapped_column(JSONType, nullable=False, default=list)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    hypotheses: Mapped[list[Hypothesis]] = relationship(
        back_populates="twin", cascade="all, delete-orphan"
    )
    monitors: Mapped[list[Monitor]] = relationship(
        back_populates="twin", cascade="all, delete-orphan"
    )
    events: Mapped[list[Event]] = relationship(back_populates="twin", cascade="all, delete-orphan")


class Hypothesis(Base):
    """Tracked underwriting hypothesis with breach threshold on a Deal Digital Twin."""

    __tablename__ = "hypotheses"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="CASCADE"), nullable=False, index=True
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    category: Mapped[str] = mapped_column(String(64), nullable=False, default="market")
    current_prob: Mapped[float] = mapped_column(Float, nullable=False, default=0.5)
    breach_threshold: Mapped[float] = mapped_column(Float, nullable=False, default=0.35)
    direction: Mapped[str] = mapped_column(String(16), nullable=False, default="below")
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="monitoring", index=True
    )
    evidence_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    twin: Mapped[Twin] = relationship(back_populates="hypotheses")
    history: Mapped[list[HypothesisHistory]] = relationship(
        back_populates="hypothesis", cascade="all, delete-orphan"
    )


class Monitor(Base):
    """Always-on Parallel web monitor linked to a Deal Digital Twin."""

    __tablename__ = "monitors"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="CASCADE"), nullable=False, index=True
    )
    parallel_monitor_id: Mapped[str | None] = mapped_column(
        String(128), unique=True, nullable=True, index=True
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    query: Mapped[str] = mapped_column(Text, nullable=False)
    monitor_type: Mapped[str] = mapped_column(String(32), nullable=False, default="event_stream")
    frequency: Mapped[str] = mapped_column(String(16), nullable=False, default="1d")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="active", index=True)
    last_triggered_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    config_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )

    twin: Mapped[Twin] = relationship(back_populates="monitors")


class Event(Base):
    """Normalized market signal, monitor alert, or public briefing event."""

    __tablename__ = "events"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="CASCADE"), nullable=True, index=True
    )
    monitor_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("monitors.id", ondelete="SET NULL"), nullable=True, index=True
    )
    external_id: Mapped[str | None] = mapped_column(
        String(255), unique=True, nullable=True, index=True
    )
    source: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="info", index=True)
    title: Mapped[str] = mapped_column(String(300), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    raw_payload: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    citations: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, nullable=False, default=list)
    triage_status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="pending", index=True
    )
    occurred_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )

    twin: Mapped[Twin | None] = relationship(back_populates="events")


class HypothesisHistory(Base):
    """Immutable audit trail of hypothesis probability updates."""

    __tablename__ = "hypothesis_history"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    hypothesis_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("hypotheses.id", ondelete="CASCADE"), nullable=False, index=True
    )
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("events.id", ondelete="SET NULL"), nullable=True, index=True
    )
    previous_prob: Mapped[float] = mapped_column(Float, nullable=False)
    new_prob: Mapped[float] = mapped_column(Float, nullable=False)
    delta: Mapped[float] = mapped_column(Float, nullable=False)
    rationale: Mapped[str] = mapped_column(Text, nullable=False, default="")
    citations: Mapped[list[dict[str, Any]]] = mapped_column(JSONType, nullable=False, default=list)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )

    hypothesis: Mapped[Hypothesis] = relationship(back_populates="history")


class AgentRun(Base):
    """Pydantic AI agent execution trace including ModelMessagesTypeAdapter history."""

    __tablename__ = "agent_runs"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="SET NULL"), nullable=True, index=True
    )
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("events.id", ondelete="SET NULL"), nullable=True, index=True
    )
    agent_name: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    model_name: Mapped[str] = mapped_column(String(128), nullable=False)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="running", index=True)
    input_summary: Mapped[str] = mapped_column(Text, nullable=False, default="")
    output_json: Mapped[dict[str, Any] | None] = mapped_column(JSONType, nullable=True)
    messages_json: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONType, nullable=False, default=list
    )
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    estimated_cost_usd: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class Feedback(Base):
    """Human calibration feedback on alerts, briefs, and agent runs."""

    __tablename__ = "feedback"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="SET NULL"), nullable=True, index=True
    )
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("events.id", ondelete="SET NULL"), nullable=True, index=True
    )
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("agent_runs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    rating: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    channel: Mapped[str] = mapped_column(String(32), nullable=False, default="web")
    actor_label: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )


class PublicEntity(Base):
    """Public real estate market entity (REIT, developer, operator, lender, municipality)."""

    __tablename__ = "public_entities"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    slug: Mapped[str] = mapped_column(String(128), unique=True, index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    ticker: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)
    cik: Mapped[str | None] = mapped_column(String(32), nullable=True)
    market: Mapped[str] = mapped_column(String(128), nullable=False, default="US National")
    website_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    attributes_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )


class AltDataSnapshot(Base):
    """Time-series public alt-data signal snapshot powering the 5-signal Radar."""

    __tablename__ = "alt_data_snapshots"
    __table_args__ = (
        Index("ix_alt_data_signal_market_time", "signal_type", "market", "captured_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="SET NULL"), nullable=True, index=True
    )
    entity_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("public_entities.id", ondelete="SET NULL"), nullable=True, index=True
    )
    signal_type: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    market: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    metric_name: Mapped[str] = mapped_column(String(128), nullable=False)
    metric_value: Mapped[float] = mapped_column(Float, nullable=False)
    metric_unit: Mapped[str] = mapped_column(String(32), nullable=False, default="count")
    baseline_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    delta_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    source_url: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    evidence_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    captured_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )


class ApiUsageLedger(Base):
    """Per-call unit economics ledger for Parallel API and OpenRouter LLM spend."""

    __tablename__ = "api_usage_ledger"
    __table_args__ = (Index("ix_api_usage_service_recorded", "service", "recorded_at"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    service: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    endpoint: Mapped[str] = mapped_column(String(128), nullable=False)
    model_or_sku: Mapped[str] = mapped_column(String(128), nullable=False)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="SET NULL"), nullable=True, index=True
    )
    agent_run_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("agent_runs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    units: Mapped[float] = mapped_column(Float, nullable=False, default=1.0)
    estimated_cost_usd: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    latency_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status_code: Mapped[int] = mapped_column(Integer, nullable=False, default=200)
    metadata_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, index=True
    )


class Subscription(Base):
    """Alert delivery subscription (email, Teams, or webhook)."""

    __tablename__ = "subscriptions"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    twin_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("twins.id", ondelete="CASCADE"), nullable=True, index=True
    )
    channel: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    target: Mapped[str] = mapped_column(String(255), nullable=False)
    min_severity: Mapped[str] = mapped_column(String(16), nullable=False, default="alert")
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, index=True)
    config_json: Mapped[dict[str, Any]] = mapped_column(JSONType, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=utcnow, onupdate=utcnow
    )
