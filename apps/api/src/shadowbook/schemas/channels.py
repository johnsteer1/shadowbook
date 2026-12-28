"""Schemas for channel adapters, webhooks, HMAC feedback, and scheduled jobs."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class DeliveryResult(BaseModel):
    """Structured delivery outcome for Outlook Graph Mail or Microsoft Teams adapters."""

    channel: Literal["email", "teams"]
    mode: Literal["live", "dry_run"]
    delivered: bool
    target: str
    status_code: int | None = None
    subject: str | None = None
    html_preview: str | None = None
    text_preview: str | None = None
    card_payload: dict[str, Any] | None = None
    detail: str = ""


class DigestAlertItem(BaseModel):
    """Normalized alert or breached hypothesis item rendered in digests and Teams cards."""

    twin_id: uuid.UUID | None = None
    twin_slug: str | None = None
    twin_name: str
    event_id: uuid.UUID | None = None
    severity: str = "info"
    title: str
    summary: str = ""
    hypothesis_facts: list[dict[str, str]] = Field(default_factory=list)


class GraphMailWebhookRequest(BaseModel):
    """Inbound Outlook / Microsoft Graph mail notification payload (100% public data only)."""

    model_config = ConfigDict(populate_by_name=True)

    external_id: str | None = Field(default=None, max_length=255)
    message_id: str | None = Field(default=None, alias="id", max_length=255)
    subject: str = Field(default="Public market briefing", max_length=300)
    body_text: str = Field(default="", alias="bodyPreview", max_length=20000)
    sender: str | dict[str, Any] | None = Field(default=None, alias="from")
    twin_id: uuid.UUID | None = None
    twin_slug: str | None = Field(default=None, max_length=128)
    severity: Literal["info", "watch", "alert", "critical"] = "info"
    source_urls: list[str] = Field(default_factory=list)
    has_attachments: bool = Field(default=False, alias="hasAttachments")
    attachments: list[Any] = Field(default_factory=list)
    attachment_count: int = Field(default=0, alias="attachmentCount")
    received_at: datetime | None = Field(default=None, alias="receivedDateTime")


class GraphMailWebhookResponse(BaseModel):
    """Response returned after processing an inbound Graph Mail webhook."""

    accepted: bool
    deduplicated: bool
    event_id: uuid.UUID
    external_id: str | None = None
    twin_id: uuid.UUID | None = None
    message: str


class TeamsWebhookRequest(BaseModel):
    """Inbound Microsoft Teams webhook payload for Adaptive Card feedback or alert notes."""

    action_type: Literal["feedback", "alert_note"] | None = None
    token: str | None = None
    rating: str | None = Field(default=None, max_length=32)
    comment: str | None = Field(default=None, max_length=2000)
    actor_label: str | None = Field(default=None, max_length=128)
    twin_id: uuid.UUID | None = None
    twin_slug: str | None = Field(default=None, max_length=128)
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
    external_id: str | None = Field(default=None, max_length=255)
    title: str | None = Field(default=None, max_length=300)
    text: str = Field(default="", max_length=10000)
    severity: Literal["info", "watch", "alert", "critical"] = "info"
    source_urls: list[str] = Field(default_factory=list)


class TeamsWebhookResponse(BaseModel):
    """Response returned after processing an inbound Microsoft Teams webhook."""

    accepted: bool
    kind: Literal["feedback", "event"]
    deduplicated: bool = False
    feedback_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    message: str


class FeedbackCreateRequest(BaseModel):
    """Request body for submitting calibration feedback via signed token or web UI."""

    token: str | None = None
    rating: str | None = Field(default=None, max_length=32)
    comment: str | None = Field(default=None, max_length=2000)
    channel: str = Field(default="web", max_length=32)
    actor_label: str | None = Field(default=None, max_length=128)
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None


class FeedbackConfirmationPreview(BaseModel):
    """Read-only confirmation preview for a signed feedback token (Safe Links protected)."""

    valid: bool = True
    requires_confirmation: bool = True
    rating: str
    channel: str
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
    recipient: str | None = None
    already_recorded: bool = False
    confirm_url: str = "/api/feedback/confirm"
    message: str = "Confirm feedback submission via POST."


class FeedbackResponse(BaseModel):
    """Persisted human calibration feedback record."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
    rating: str
    comment: str | None = None
    channel: str
    actor_label: str | None = None
    deduplicated: bool = False
    message: str = "Feedback recorded."
    created_at: datetime


class JobExecutionResponse(BaseModel):
    """Execution summary for scheduled delivery jobs such as daily-digest."""

    job_name: str
    status: Literal["completed", "skipped"]
    dry_run: bool
    executed_at: datetime
    active_twins_count: int
    breached_hypotheses_count: int
    recent_alerts_count: int
    deliveries: list[DeliveryResult] = Field(default_factory=list)
    summary: str


class SignalFreshnessSummary(BaseModel):
    """Freshness metrics for a single public alt-data signal type."""

    signal_type: str
    snapshot_count: int
    markets_covered: int
    latest_captured_at: datetime | None = None
    age_hours: float | None = None
    is_stale: bool


class RadarRefreshResponse(BaseModel):
    """Execution summary for the scheduled radar-refresh freshness and spend-headroom job."""

    job_name: str = "radar_refresh"
    status: Literal["completed", "skipped"]
    executed_at: datetime
    total_snapshots: int
    signal_freshness: list[SignalFreshnessSummary] = Field(default_factory=list)
    stale_signal_types: list[str] = Field(default_factory=list)
    parallel_spend_24h_usd: float
    parallel_daily_cap_usd: float
    parallel_headroom_usd: float
    can_run_refresh: bool
    summary: str
