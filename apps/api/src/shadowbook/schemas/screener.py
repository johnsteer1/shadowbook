"""Pydantic schemas for the 60-Second Public Red-Team Screener."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from shadowbook.schemas.common import validate_http_url


class RedFlagItem(BaseModel):
    """Structured public-data risk or red flag identified during screening."""

    severity: Literal["high", "medium", "low"]
    title: str = Field(min_length=2, max_length=240)
    detail: str = Field(min_length=2, max_length=2000)
    citation_url: str | None = Field(default=None, max_length=2048)

    @field_validator("citation_url")
    @classmethod
    def _validate_citation_url(cls, value: str | None) -> str | None:
        if value is None or not value.strip():
            return None
        return validate_http_url(value)


class ProposedHypothesis(BaseModel):
    """Trackable underwriting hypothesis proposed for a Deal Digital Twin."""

    title: str = Field(min_length=3, max_length=255)
    category: str = Field(default="market", min_length=2, max_length=64)
    initial_prob: float = Field(ge=0.0, le=1.0)
    breach_threshold: float = Field(ge=0.0, le=1.0)
    direction: Literal["below", "above"] = "below"
    rationale: str = Field(min_length=3, max_length=2000)


class SuggestedMonitor(BaseModel):
    """Always-on Parallel web monitor recommended for ongoing surveillance."""

    name: str = Field(min_length=2, max_length=200)
    query: str = Field(min_length=3, max_length=1000)
    frequency: Literal["1h", "6h", "1d", "1w"] = "1d"


class PublicCitation(BaseModel):
    """Verifiable public source cited by the screener agent."""

    title: str = Field(min_length=1, max_length=300)
    url: str = Field(min_length=4, max_length=2048)
    excerpt: str = Field(default="", max_length=1000)

    @field_validator("url")
    @classmethod
    def _validate_url(cls, value: str) -> str:
        return validate_http_url(value)


class ScreenerReport(BaseModel):
    """Structured red-team investment screening report grounded in 100% public data."""

    deal_name: str = Field(min_length=2, max_length=255)
    asset_class: str = Field(min_length=2, max_length=64)
    market: str = Field(min_length=2, max_length=128)
    submarket: str | None = Field(default=None, max_length=128)
    verdict: Literal["proceed", "caution", "pass"]
    conviction_score: int = Field(ge=0, le=100)
    thesis_summary: str = Field(min_length=10, max_length=3000)
    red_flags: list[RedFlagItem] = Field(default_factory=list)
    proposed_hypotheses: list[ProposedHypothesis] = Field(default_factory=list)
    suggested_monitors: list[SuggestedMonitor] = Field(default_factory=list)
    public_citations: list[PublicCitation] = Field(default_factory=list)


class ScreenerRequest(BaseModel):
    """Request payload for POST /api/screen (strictly public inputs, zero file uploads)."""

    deal_prompt: str = Field(
        min_length=3,
        max_length=2000,
        description="Public property name, REIT/operator, address, or market opportunity.",
    )
    asset_class: str = Field(default="Multifamily", min_length=2, max_length=64)
    market: str | None = Field(default=None, max_length=128)
    thesis_angle: str | None = Field(
        default=None,
        max_length=2000,
        description="Optional public investment thesis or risk focus to red-team.",
    )
    public_urls: list[str] = Field(
        default_factory=list,
        max_length=10,
        description="Optional public HTTP/HTTPS URLs to extract (municipal filings, SEC links).",
    )

    @field_validator("deal_prompt")
    @classmethod
    def _strip_prompt(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 3:
            raise ValueError("deal_prompt must contain at least 3 non-whitespace characters.")
        return cleaned

    @field_validator("public_urls")
    @classmethod
    def _validate_public_urls(cls, urls: list[str]) -> list[str]:
        cleaned: list[str] = []
        for raw in urls:
            candidate = raw.strip()
            if not candidate:
                continue
            cleaned.append(validate_http_url(candidate))
        return cleaned


class RecentScreenItem(BaseModel):
    """Summary of a completed public screener run from agent_runs."""

    id: uuid.UUID
    agent_name: str
    model_name: str
    status: str
    input_summary: str
    report: ScreenerReport | None = None
    input_tokens: int
    output_tokens: int
    estimated_cost_usd: float
    latency_ms: int
    started_at: datetime
    completed_at: datetime | None = None


class RecentScreensResponse(BaseModel):
    """List of recent completed public screener runs."""

    items: list[RecentScreenItem]
    total: int
