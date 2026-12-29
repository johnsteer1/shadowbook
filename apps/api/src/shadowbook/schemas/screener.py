"""Pydantic schemas for the 60-Second Public Red-Team Screener."""

from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from shadowbook.schemas.common import validate_http_url

# Structured deal ontology shared by the screener and Deal Digital Twin promotion.
DealType = Literal[
    "single_asset_acquisition",
    "development_land",
    "adaptive_reuse_conversion",
    "public_reit_ma",
    "distressed_debt_cmbs",
]
DealStrategy = Literal["core", "core_plus", "value_add", "opportunistic", "credit_debt"]
DealRole = Literal["equity_buyer", "lender_note_buyer", "jv_partner", "skeptic_short"]

DEAL_PROMPT_MIN_WORDS = 4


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
    # Optional so previously archived agent_runs.output_json rows still deserialize.
    deal_type: DealType | None = None
    strategy: DealStrategy | None = None
    role: DealRole | None = None
    verdict: Literal["proceed", "caution", "pass"]
    conviction_score: int = Field(ge=0, le=100)
    thesis_summary: str = Field(min_length=10, max_length=3000)
    red_flags: list[RedFlagItem] = Field(default_factory=list)
    proposed_hypotheses: list[ProposedHypothesis] = Field(default_factory=list)
    suggested_monitors: list[SuggestedMonitor] = Field(default_factory=list)
    public_citations: list[PublicCitation] = Field(default_factory=list)


class ScreenerRequest(BaseModel):
    """Request payload for POST /api/screen (strictly public inputs, zero file uploads).

    Shadowbook screens a specific deal (asset, transaction, and caller role), never a
    whole market, sector, or bare ticker — every field is required except the optional
    deal-specification metadata and public URLs.
    """

    deal_prompt: str = Field(
        min_length=15,
        max_length=2000,
        description=(
            "Specific deal description: property/asset, address or submarket, transaction "
            "structure, and counterparty. Not a bare market, sector, or ticker query."
        ),
    )
    deal_type: DealType = Field(
        description="Deal archetype being screened (acquisition, development land, etc.).",
    )
    strategy: DealStrategy = Field(
        description="Investment strategy mandate (core, value_add, opportunistic, credit_debt...).",
    )
    asset_class: str = Field(
        min_length=2,
        max_length=64,
        description="Property type, e.g. Industrial, Multifamily, Self-Storage.",
    )
    market: str = Field(
        min_length=2,
        max_length=128,
        description="Metro / market, e.g. Austin, TX.",
    )
    thesis_angle: str = Field(
        min_length=20,
        max_length=2000,
        description="Public investment thesis or risk angle to red-team.",
    )
    role: DealRole = Field(
        default="equity_buyer",
        description="The caller's seat in the deal, which orients hypothesis direction.",
    )
    scale_and_basis: str | None = Field(
        default=None,
        max_length=300,
        description="Optional deal scale and valuation basis, e.g. '$48M / $185 per SF'.",
    )
    counterparty: str | None = Field(
        default=None,
        max_length=300,
        description="Optional public counterparty (seller, sponsor, borrower, or REIT).",
    )
    public_urls: list[str] = Field(
        default_factory=list,
        max_length=10,
        description="Optional public HTTP/HTTPS URLs to extract (municipal filings, SEC links).",
    )

    @field_validator("deal_prompt")
    @classmethod
    def _validate_deal_prompt(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 15:
            raise ValueError(
                "deal_prompt must contain at least 15 non-whitespace characters describing a "
                "specific deal."
            )
        if len(cleaned.split()) < DEAL_PROMPT_MIN_WORDS:
            raise ValueError(
                "deal_prompt looks like a bare market, sector, or ticker query. Shadowbook "
                "screens specific deals, not whole markets or bare tickers — describe the "
                "property or note, its location, and the transaction (for example: 'Acquire "
                "the 420k SF infill warehouse at 100 Logistics Way, Round Rock TX from Prologis')."
            )
        return cleaned

    @field_validator("asset_class", "market")
    @classmethod
    def _strip_short_text(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 2:
            raise ValueError("Field must contain at least 2 non-whitespace characters.")
        return cleaned

    @field_validator("thesis_angle")
    @classmethod
    def _validate_thesis_angle(cls, value: str) -> str:
        cleaned = value.strip()
        if len(cleaned) < 20:
            raise ValueError("thesis_angle must contain at least 20 non-whitespace characters.")
        return cleaned

    @field_validator("scale_and_basis", "counterparty")
    @classmethod
    def _strip_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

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
