"""Schemas for Pydantic AI webhook triage decisions and Parallel monitor webhooks."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from shadowbook.schemas.common import validate_http_url

TriageSeverity = Literal["info", "watch", "alert", "critical"]
MAX_WEBHOOK_CITATIONS = 25


class TriageCitation(BaseModel):
    """Public-data source citation supporting a triage probability update."""

    title: str = Field(default="", max_length=300)
    url: str = Field(min_length=1, max_length=2048)
    excerpt: str = Field(default="", max_length=1000)
    published_at: str | None = Field(default=None, max_length=64)

    @field_validator("url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        return validate_http_url(value)


class HypothesisProbabilityUpdate(BaseModel):
    """Structured probability revision for a single underwriting hypothesis."""

    hypothesis_id: uuid.UUID
    new_prob: float = Field(ge=0.0, le=1.0)
    rationale: str = Field(min_length=1, max_length=2000)
    citations: list[TriageCitation] = Field(default_factory=list)


class TriageDecision(BaseModel):
    """Structured output returned by the Shadowbook webhook triage agent."""

    severity: TriageSeverity
    summary: str = Field(min_length=1, max_length=2000)
    material_impact: bool
    hypothesis_updates: list[HypothesisProbabilityUpdate] = Field(default_factory=list)
    recommended_action: str = Field(min_length=1, max_length=1000)


class ParallelWebhookPayload(BaseModel):
    """Incoming payload from Parallel Web Systems monitor webhook or simulator."""

    model_config = ConfigDict(extra="allow")

    external_id: str | None = Field(default=None, max_length=255)
    event_id: str | None = Field(default=None, max_length=255)
    parallel_monitor_id: str | None = Field(default=None, max_length=128)
    monitor_id: str | None = Field(default=None, max_length=128)
    twin_slug: str | None = Field(default=None, max_length=128)
    title: str | None = Field(default=None, max_length=300)
    summary: str | None = Field(default=None, max_length=4000)
    severity: TriageSeverity | None = None
    occurred_at: datetime | None = None
    citations: list[dict[str, Any]] = Field(default_factory=list)
    data: dict[str, Any] = Field(default_factory=dict)

    def resolved_external_id(self) -> str | None:
        """Return canonical deduplication ID from top-level fields or nested data."""
        for candidate in (
            self.external_id,
            self.event_id,
            self.data.get("event_id") if isinstance(self.data, dict) else None,
            self.data.get("id") if isinstance(self.data, dict) else None,
        ):
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()[:255]
        return None

    def resolved_monitor_id(self) -> str | None:
        """Return Parallel monitor identifier from top-level fields or nested data."""
        for candidate in (
            self.parallel_monitor_id,
            self.monitor_id,
            self.data.get("monitor_id") if isinstance(self.data, dict) else None,
        ):
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()[:128]
        return None

    def resolved_title(self) -> str:
        """Return normalized signal title."""
        candidates = [
            self.title,
            self.data.get("title") if isinstance(self.data, dict) else None,
            self.data.get("headline") if isinstance(self.data, dict) else None,
        ]
        for candidate in candidates:
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()[:300]
        return "Parallel Monitor Signal"

    def resolved_summary(self) -> str:
        """Return normalized signal summary."""
        candidates = [
            self.summary,
            self.data.get("summary") if isinstance(self.data, dict) else None,
            self.data.get("output") if isinstance(self.data, dict) else None,
            self.data.get("description") if isinstance(self.data, dict) else None,
        ]
        for candidate in candidates:
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()[:4000]
        return ""

    def resolved_citations(self) -> list[dict[str, Any]]:
        """Extract normalized, strictly validated public citations (capped at 25)."""
        raw_items: list[Any] = list(self.citations)
        if not raw_items and isinstance(self.data, dict):
            nested = self.data.get("citations") or self.data.get("source_urls") or []
            if isinstance(nested, list):
                raw_items = nested

        normalized: list[dict[str, Any]] = []
        for item in raw_items:
            if len(normalized) >= MAX_WEBHOOK_CITATIONS:
                break
            if isinstance(item, str):
                try:
                    valid_url = validate_http_url(item)
                except ValueError:
                    continue
                normalized.append({"url": valid_url, "title": valid_url[:300], "excerpt": ""})
            elif isinstance(item, dict):
                raw_url = str(item.get("url") or "")
                try:
                    valid_url = validate_http_url(raw_url)
                except ValueError:
                    continue
                normalized.append(
                    {
                        "url": valid_url,
                        "title": str(item.get("title") or valid_url)[:300],
                        "excerpt": str(item.get("excerpt") or "")[:1000],
                        "published_at": item.get("published_at"),
                    }
                )
        return normalized


class ParallelWebhookResponse(BaseModel):
    """Structured response returned by POST /api/webhooks/parallel."""

    status: Literal["processed", "duplicate", "ignored"]
    deduplicated: bool = False
    event_id: uuid.UUID | None = None
    twin_slug: str | None = None
    severity: str | None = None
    triage_status: str | None = None
    updated_hypotheses: int = 0
    breached_hypotheses: int = 0
    agent_run_id: uuid.UUID | None = None
    decision: TriageDecision | None = None
