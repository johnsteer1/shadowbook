"""Typed Parallel Web Systems HTTP client with ledger accounting and daily spend guard.

INVARIANT: All HTTP calls to api.parallel.ai MUST live exclusively in this module.
"""

from __future__ import annotations

import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.config import Settings, get_settings
from shadowbook.db.models import ApiUsageLedger

ESTIMATED_SKU_COST_USD: dict[str, float] = {
    "search:turbo": 0.002,
    "search:fast": 0.004,
    "search:basic": 0.006,
    "search:advanced": 0.010,
    "extract:fast": 0.005,
    "extract:advanced": 0.015,
    "monitor:create": 0.010,
    "task:lite": 0.020,
    "task:base": 0.050,
    "task:core": 0.150,
    "task:pro": 0.500,
}


class SpendCapExceededError(RuntimeError):
    """Raised when the daily Parallel API spend cap would be exceeded."""


class ParallelSearchResult(BaseModel):
    """Single result item from Parallel Search API."""

    url: str
    title: str | None = None
    publish_date: str | None = None
    excerpts: list[str] = Field(default_factory=list)


class ParallelSearchResponse(BaseModel):
    """Typed response from POST /v1/search."""

    search_id: str = ""
    results: list[ParallelSearchResult] = Field(default_factory=list)
    session_id: str | None = None


class ParallelExtractResult(BaseModel):
    """Single extracted document from Parallel Extract API."""

    url: str
    title: str | None = None
    publish_date: str | None = None
    excerpts: list[str] = Field(default_factory=list)
    full_content: str | None = None


class ParallelExtractResponse(BaseModel):
    """Typed response from POST /v1/extract."""

    extract_id: str = ""
    results: list[ParallelExtractResult] = Field(default_factory=list)
    errors: list[dict[str, Any]] = Field(default_factory=list)


class ParallelMonitorResponse(BaseModel):
    """Typed response from POST /v1/monitors."""

    monitor_id: str = ""
    status: str = "active"
    raw: dict[str, Any] = Field(default_factory=dict)


class ParallelClient:
    """Async httpx wrapper for Parallel Web Systems API with spend guard and cost logging."""

    def __init__(
        self,
        *,
        settings: Settings | None = None,
        db: AsyncSession | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._db = db
        self._owns_client = http_client is None
        self._http = http_client or httpx.AsyncClient(
            base_url=self._settings.parallel_base_url,
            timeout=httpx.Timeout(30.0, connect=10.0),
        )

    async def aclose(self) -> None:
        """Close the underlying httpx client if owned by this instance."""
        if self._owns_client:
            await self._http.aclose()

    def _headers(self) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "x-api-key": self._settings.parallel_api_key,
        }

    async def get_today_spend_usd(self) -> float:
        """Compute total estimated Parallel API spend over the last 24 hours."""
        if self._db is None:
            return 0.0
        cutoff = datetime.now(tz=UTC) - timedelta(hours=24)
        stmt = select(func.coalesce(func.sum(ApiUsageLedger.estimated_cost_usd), 0.0)).where(
            ApiUsageLedger.service == "parallel",
            ApiUsageLedger.recorded_at >= cutoff,
        )
        result = await self._db.execute(stmt)
        return float(result.scalar_one() or 0.0)

    async def _enforce_spend_cap(self, estimated_cost: float) -> None:
        cap = self._settings.parallel_daily_spend_cap_usd
        if cap <= 0:
            return
        spent = await self.get_today_spend_usd()
        if spent + estimated_cost > cap:
            raise SpendCapExceededError(
                f"Daily Parallel spend cap (${cap:.2f}) exceeded (spent=${spent:.4f}, "
                f"next=${estimated_cost:.4f})."
            )

    async def _record_usage(
        self,
        *,
        endpoint: str,
        sku: str,
        estimated_cost_usd: float,
        latency_ms: int,
        status_code: int,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> None:
        if self._db is None:
            return
        entry = ApiUsageLedger(
            service="parallel",
            endpoint=endpoint,
            model_or_sku=sku,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            units=1.0,
            estimated_cost_usd=estimated_cost_usd,
            latency_ms=latency_ms,
            status_code=status_code,
            metadata_json=metadata or {},
        )
        self._db.add(entry)
        await self._db.flush()

    async def search(
        self,
        *,
        objective: str,
        search_queries: list[str],
        mode: str = "fast",
        max_results: int = 8,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
    ) -> ParallelSearchResponse:
        """Execute POST /v1/search with spend guard and usage ledger logging."""
        sku = f"search:{mode}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.005)
        await self._enforce_spend_cap(est_cost)

        payload: dict[str, Any] = {
            "objective": objective,
            "search_queries": search_queries[:3],
            "mode": mode,
            "advanced_settings": {"max_results": max_results},
        }
        start = time.perf_counter()
        response = await self._http.post("/v1/search", headers=self._headers(), json=payload)
        latency_ms = int((time.perf_counter() - start) * 1000)

        await self._record_usage(
            endpoint="/v1/search",
            sku=sku,
            estimated_cost_usd=est_cost,
            latency_ms=latency_ms,
            status_code=response.status_code,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"query_count": len(search_queries[:3]), "mode": mode},
        )
        response.raise_for_status()
        return ParallelSearchResponse.model_validate(response.json())

    async def extract(
        self,
        *,
        urls: list[str],
        objective: str,
        full_content: bool = False,
        mode: str = "fast",
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
    ) -> ParallelExtractResponse:
        """Execute POST /v1/extract with spend guard and usage ledger logging."""
        sku = f"extract:{mode}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.005) * max(len(urls), 1)
        await self._enforce_spend_cap(est_cost)

        payload: dict[str, Any] = {
            "urls": urls[:20],
            "objective": objective,
            "advanced_settings": {"full_content": full_content},
        }
        start = time.perf_counter()
        response = await self._http.post("/v1/extract", headers=self._headers(), json=payload)
        latency_ms = int((time.perf_counter() - start) * 1000)

        await self._record_usage(
            endpoint="/v1/extract",
            sku=sku,
            estimated_cost_usd=est_cost,
            latency_ms=latency_ms,
            status_code=response.status_code,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"url_count": len(urls[:20]), "mode": mode},
        )
        response.raise_for_status()
        return ParallelExtractResponse.model_validate(response.json())

    async def create_monitor(
        self,
        *,
        query: str,
        webhook_url: str,
        frequency: str = "1d",
        monitor_type: str = "event_stream",
        twin_id: uuid.UUID | None = None,
    ) -> ParallelMonitorResponse:
        """Execute POST /v1/monitors to register a recurring public-web monitor."""
        sku = "monitor:create"
        est_cost = ESTIMATED_SKU_COST_USD[sku]
        await self._enforce_spend_cap(est_cost)

        payload: dict[str, Any] = {
            "type": monitor_type,
            "frequency": frequency,
            "processor": "lite",
            "settings": {"query": query},
            "webhook": {"url": webhook_url},
        }
        start = time.perf_counter()
        response = await self._http.post("/v1/monitors", headers=self._headers(), json=payload)
        latency_ms = int((time.perf_counter() - start) * 1000)

        await self._record_usage(
            endpoint="/v1/monitors",
            sku=sku,
            estimated_cost_usd=est_cost,
            latency_ms=latency_ms,
            status_code=response.status_code,
            twin_id=twin_id,
            metadata={"frequency": frequency, "type": monitor_type},
        )
        response.raise_for_status()
        data: dict[str, Any] = response.json()
        return ParallelMonitorResponse(
            monitor_id=str(data.get("monitor_id") or data.get("id") or ""),
            status=str(data.get("status") or "active"),
            raw=data,
        )
