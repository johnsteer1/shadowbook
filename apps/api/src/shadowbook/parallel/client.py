"""Typed Parallel Web Systems HTTP client with ledger accounting and daily spend guard.

INVARIANT: All HTTP calls to api.parallel.ai MUST live exclusively in this module.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from urllib.parse import quote

import httpx
from pydantic import BaseModel, Field
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from shadowbook.config import Settings, get_settings
from shadowbook.db.models import AgentRun, ApiUsageLedger, Twin

logger = logging.getLogger(__name__)

# Fixed advisory lock key dedicated to serializing Parallel daily spend reservations on Postgres.
_PARALLEL_SPEND_LOCK_KEY = 738_219_401

ESTIMATED_SKU_COST_USD: dict[str, float] = {
    "search:turbo": 0.002,
    "search:fast": 0.004,
    "search:basic": 0.006,
    "search:advanced": 0.010,
    "extract:fast": 0.005,
    "extract:advanced": 0.015,
    "monitor:create": 0.010,
    "monitor:cancel": 0.000,
    "monitor:events": 0.000,
    "task:lite": 0.020,
    "task:base": 0.050,
    "task:core": 0.150,
    "task:pro": 0.500,
    "task:status": 0.000,
    "findall:preview": 0.020,
    "findall:base": 0.050,
    "findall:core": 0.150,
    "findall:pro": 0.400,
}


def _sanitize_path_segment(value: str, field_name: str) -> str:
    """Validate and URL-encode a single path segment identifier."""
    cleaned = value.strip()
    if (
        not cleaned
        or cleaned in {".", ".."}
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
    ):
        raise ValueError(f"{field_name} must be a non-empty identifier without path separators.")
    return quote(cleaned, safe="")


class SpendCapExceededError(RuntimeError):
    """Raised when the daily Parallel API spend cap would be exceeded."""


class AccountingUnavailableError(RuntimeError):
    """Raised when ParallelClient is invoked without a database session for spend accounting."""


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


class ParallelMonitorEventsResponse(BaseModel):
    """Typed response from GET /v1/monitors/{monitor_id}/events."""

    events: list[dict[str, Any]]


class ParallelCancelMonitorResponse(BaseModel):
    """Typed response from POST /v1/monitors/{monitor_id}/cancel."""

    monitor_id: str
    status: str = "cancelled"
    raw: dict[str, Any] = Field(default_factory=dict)


class ParallelTaskRunResponse(BaseModel):
    """Typed response from POST /v1/tasks/runs and GET /v1/tasks/runs/{run_id}."""

    run_id: str = ""
    status: str = "queued"
    processor: str = "lite"
    output: dict[str, Any] | list[Any] | str | None = None
    basis: list[dict[str, Any]] = Field(default_factory=list)
    raw: dict[str, Any] = Field(default_factory=dict)


class ParallelFindAllResponse(BaseModel):
    """Typed response from POST /v1beta/findall/runs."""

    findall_id: str = ""
    status: str = "queued"
    generator: str = "base"
    match_limit: int = 10
    matches: list[dict[str, Any]] = Field(default_factory=list)
    raw: dict[str, Any] = Field(default_factory=dict)


class ParallelClient:
    """Async httpx wrapper for Parallel Web Systems API with spend guard and durable accounting."""

    def __init__(
        self,
        *,
        db: AsyncSession | None = None,
        accounting_session_factory: async_sessionmaker[AsyncSession] | None = None,
        settings: Settings | None = None,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings or get_settings()
        self._db = db
        self._db_lock = asyncio.Lock()
        self._accounting_session_factory = accounting_session_factory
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

    def _require_storage(self) -> None:
        if self._accounting_session_factory is None and self._db is None:
            raise AccountingUnavailableError(
                "ParallelClient requires `db` or `accounting_session_factory` to enforce spend "
                "caps and record ApiUsageLedger entries."
            )

    async def _query_today_spend(self, session: AsyncSession) -> float:
        cutoff = datetime.now(tz=UTC) - timedelta(hours=24)
        stmt = select(func.coalesce(func.sum(ApiUsageLedger.estimated_cost_usd), 0.0)).where(
            ApiUsageLedger.service == "parallel",
            ApiUsageLedger.recorded_at >= cutoff,
        )
        result = await session.execute(stmt)
        return float(result.scalar_one() or 0.0)

    async def get_today_spend_usd(self) -> float:
        """Compute total estimated Parallel API spend over the last 24 hours."""
        self._require_storage()
        if self._accounting_session_factory is not None:
            async with self._accounting_session_factory() as session:
                return await self._query_today_spend(session)
        assert self._db is not None
        async with self._db_lock:
            return await self._query_today_spend(self._db)

    async def _reserve_budget(
        self,
        *,
        endpoint: str,
        sku: str,
        estimated_cost_usd: float,
        units: float,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> uuid.UUID:
        """Atomically verify daily cap and insert a durable ApiUsageLedger reservation row."""
        self._require_storage()
        cap = self._settings.parallel_daily_spend_cap_usd

        async def _do_reserve(session: AsyncSession) -> uuid.UUID:
            bind = session.get_bind()
            if bind is not None and bind.dialect.name == "postgresql":
                await session.execute(
                    text("SELECT pg_advisory_xact_lock(:key)"),
                    {"key": _PARALLEL_SPEND_LOCK_KEY},
                )
            if cap > 0:
                spent = await self._query_today_spend(session)
                if spent + estimated_cost_usd > cap:
                    raise SpendCapExceededError(
                        f"Daily Parallel spend cap (${cap:.2f}) exceeded "
                        f"(spent=${spent:.4f}, next=${estimated_cost_usd:.4f})."
                    )
            resolved_twin_id = twin_id
            resolved_agent_run_id = agent_run_id
            extra_meta = dict(metadata or {})
            if self._accounting_session_factory is not None:
                if (
                    resolved_twin_id is not None
                    and await session.get(Twin, resolved_twin_id) is None
                ):
                    extra_meta["pending_twin_id"] = str(resolved_twin_id)
                    resolved_twin_id = None
                if (
                    resolved_agent_run_id is not None
                    and await session.get(AgentRun, resolved_agent_run_id) is None
                ):
                    extra_meta["pending_agent_run_id"] = str(resolved_agent_run_id)
                    resolved_agent_run_id = None

            entry = ApiUsageLedger(
                service="parallel",
                endpoint=endpoint,
                model_or_sku=sku,
                twin_id=resolved_twin_id,
                agent_run_id=resolved_agent_run_id,
                units=units,
                estimated_cost_usd=estimated_cost_usd,
                latency_ms=0,
                status_code=0,
                metadata_json={**extra_meta, "state": "reserved"},
            )
            session.add(entry)
            await session.flush()
            return entry.id

        if self._accounting_session_factory is not None:
            async with self._accounting_session_factory() as session, session.begin():
                return await _do_reserve(session)

        assert self._db is not None
        async with self._db_lock:
            return await _do_reserve(self._db)

    async def _finalize_reservation(
        self,
        ledger_id: uuid.UUID,
        *,
        latency_ms: int,
        status_code: int,
        error: str | None = None,
        state: Literal["completed", "failed", "cancelled"] | None = None,
    ) -> None:
        """Reconcile a previously reserved ApiUsageLedger row with HTTP outcome."""
        resolved_state = state or ("failed" if error else "completed")

        async def _do_update(session: AsyncSession) -> None:
            entry = await session.get(ApiUsageLedger, ledger_id)
            if entry is None:
                return
            entry.latency_ms = latency_ms
            entry.status_code = status_code
            updated_meta = dict(entry.metadata_json or {})
            updated_meta["state"] = resolved_state
            if error:
                updated_meta["error"] = error[:500]
            entry.metadata_json = updated_meta
            await session.flush()

        if self._accounting_session_factory is not None:
            async with self._accounting_session_factory() as session, session.begin():
                await _do_update(session)
            return

        assert self._db is not None
        async with self._db_lock:
            await _do_update(self._db)

    async def _request_with_accounting(
        self,
        *,
        method: Literal["GET", "POST"],
        endpoint: str,
        sku: str,
        estimated_cost_usd: float,
        units: float,
        payload: dict[str, Any] | None = None,
        params: dict[str, str] | None = None,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> httpx.Response:
        """Reserve budget, execute HTTP request, and reconcile ledger on success or failure."""
        ledger_id = await self._reserve_budget(
            endpoint=endpoint,
            sku=sku,
            estimated_cost_usd=estimated_cost_usd,
            units=units,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata=metadata,
        )
        start = time.perf_counter()
        try:
            if payload is not None:
                response = await self._http.request(
                    method, endpoint, headers=self._headers(), json=payload
                )
            else:
                response = await self._http.request(
                    method, endpoint, headers=self._headers(), params=params
                )
        except asyncio.CancelledError:
            latency_ms = int((time.perf_counter() - start) * 1000)
            with contextlib.suppress(Exception):
                await self._finalize_reservation(
                    ledger_id,
                    latency_ms=latency_ms,
                    status_code=0,
                    error="CancelledError: request cancelled",
                    state="cancelled",
                )
            raise
        except Exception as exc:
            latency_ms = int((time.perf_counter() - start) * 1000)
            await self._finalize_reservation(
                ledger_id,
                latency_ms=latency_ms,
                status_code=0,
                error=f"{type(exc).__name__}: {exc}",
            )
            raise

        latency_ms = int((time.perf_counter() - start) * 1000)
        error_msg = None if response.is_success else f"HTTP {response.status_code}"
        await self._finalize_reservation(
            ledger_id,
            latency_ms=latency_ms,
            status_code=response.status_code,
            error=error_msg,
        )
        response.raise_for_status()
        return response

    async def _post_with_accounting(
        self,
        *,
        endpoint: str,
        sku: str,
        estimated_cost_usd: float,
        units: float,
        payload: dict[str, Any],
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> httpx.Response:
        """Reserve budget, perform HTTP POST, and reconcile ledger on both success and failure."""
        return await self._request_with_accounting(
            method="POST",
            endpoint=endpoint,
            sku=sku,
            estimated_cost_usd=estimated_cost_usd,
            units=units,
            payload=payload,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata=metadata,
        )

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
        """Execute POST /v1/search with atomic spend guard and usage ledger logging."""
        queries = [q.strip() for q in search_queries if q.strip()][:3]
        if not queries:
            raise ValueError("search_queries must contain at least one non-empty query.")

        sku = f"search:{mode}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.005)
        payload: dict[str, Any] = {
            "objective": objective,
            "search_queries": queries,
            "mode": mode,
            "advanced_settings": {"max_results": max_results},
        }
        response = await self._post_with_accounting(
            endpoint="/v1/search",
            sku=sku,
            estimated_cost_usd=est_cost,
            units=1.0,
            payload=payload,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"query_count": len(queries), "mode": mode},
        )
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
        """Execute POST /v1/extract with normalized URL list, spend guard, and ledger logging."""
        normalized_urls = [u.strip() for u in urls if u.strip()][:20]
        if not normalized_urls:
            raise ValueError("urls must contain at least one non-empty URL.")

        sku = f"extract:{mode}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.005) * len(normalized_urls)
        payload: dict[str, Any] = {
            "urls": normalized_urls,
            "objective": objective,
            "advanced_settings": {"full_content": full_content},
        }
        response = await self._post_with_accounting(
            endpoint="/v1/extract",
            sku=sku,
            estimated_cost_usd=est_cost,
            units=float(len(normalized_urls)),
            payload=payload,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"url_count": len(normalized_urls), "mode": mode},
        )
        return ParallelExtractResponse.model_validate(response.json())

    async def create_monitor(
        self,
        *,
        webhook_url: str,
        query: str | None = None,
        task_run_id: str | None = None,
        frequency: str = "1d",
        monitor_type: Literal["event_stream", "snapshot"] = "event_stream",
        twin_id: uuid.UUID | None = None,
    ) -> ParallelMonitorResponse:
        """Execute POST /v1/monitors with settings validated for the monitor type."""
        settings_payload: dict[str, Any]
        if monitor_type == "event_stream":
            if not query or not query.strip():
                raise ValueError("event_stream monitors require a non-empty `query`.")
            settings_payload = {"query": query.strip()}
        elif monitor_type == "snapshot":
            if not task_run_id or not task_run_id.strip():
                raise ValueError("snapshot monitors require a non-empty `task_run_id`.")
            settings_payload = {"task_run_id": task_run_id.strip()}
        else:
            raise ValueError(f"Unsupported monitor_type: {monitor_type}")

        sku = "monitor:create"
        est_cost = ESTIMATED_SKU_COST_USD[sku]
        payload: dict[str, Any] = {
            "type": monitor_type,
            "frequency": frequency,
            "processor": "lite",
            "settings": settings_payload,
            "webhook": {"url": webhook_url, "event_types": ["monitor.event.detected"]},
        }
        response = await self._post_with_accounting(
            endpoint="/v1/monitors",
            sku=sku,
            estimated_cost_usd=est_cost,
            units=1.0,
            payload=payload,
            twin_id=twin_id,
            metadata={"frequency": frequency, "type": monitor_type},
        )
        data: dict[str, Any] = response.json()
        return ParallelMonitorResponse(
            monitor_id=str(data.get("monitor_id") or data.get("id") or ""),
            status=str(data.get("status") or "active"),
            raw=data,
        )

    async def cancel_monitor(
        self,
        monitor_id: str,
        *,
        twin_id: uuid.UUID | None = None,
    ) -> ParallelCancelMonitorResponse:
        """Execute POST /v1/monitors/{monitor_id}/cancel with ledger accounting."""
        safe_id = _sanitize_path_segment(monitor_id, "monitor_id")
        sku = "monitor:cancel"
        response = await self._request_with_accounting(
            method="POST",
            endpoint=f"/v1/monitors/{safe_id}/cancel",
            sku=sku,
            estimated_cost_usd=ESTIMATED_SKU_COST_USD[sku],
            units=1.0,
            twin_id=twin_id,
            metadata={"monitor_id": monitor_id.strip()},
        )
        data: dict[str, Any] = response.json() if response.content else {}
        return ParallelCancelMonitorResponse(
            monitor_id=str(data.get("monitor_id") or data.get("id") or monitor_id.strip()),
            status=str(data.get("status") or "cancelled"),
            raw=data,
        )

    async def get_monitor_events(
        self,
        monitor_id: str,
        *,
        event_group_id: str,
        twin_id: uuid.UUID | None = None,
    ) -> ParallelMonitorEventsResponse:
        """Execute GET /v1/monitors/{monitor_id}/events for a single monitor execution."""
        safe_id = _sanitize_path_segment(monitor_id, "monitor_id")
        sku = "monitor:events"
        response = await self._request_with_accounting(
            method="GET",
            endpoint=f"/v1/monitors/{safe_id}/events",
            sku=sku,
            estimated_cost_usd=ESTIMATED_SKU_COST_USD[sku],
            units=1.0,
            params={"event_group_id": event_group_id},
            twin_id=twin_id,
            metadata={"monitor_id": monitor_id.strip(), "event_group_id": event_group_id},
        )
        return ParallelMonitorEventsResponse.model_validate(response.json())

    async def create_task_run(
        self,
        input_prompt: str,
        processor: str = "lite",
        output_schema: dict[str, Any] | None = None,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
    ) -> ParallelTaskRunResponse:
        """Execute POST /v1/tasks/runs for Parallel deep research tasks."""
        cleaned_prompt = input_prompt.strip()
        if not cleaned_prompt:
            raise ValueError("input_prompt must be non-empty.")

        sku = f"task:{processor}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.050)
        payload: dict[str, Any] = {
            "input": cleaned_prompt,
            "processor": processor,
        }
        if output_schema is not None:
            payload["task_spec"] = {"output_schema": output_schema}

        response = await self._post_with_accounting(
            endpoint="/v1/tasks/runs",
            sku=sku,
            estimated_cost_usd=est_cost,
            units=1.0,
            payload=payload,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"processor": processor, "has_output_schema": output_schema is not None},
        )
        data: dict[str, Any] = response.json()
        raw_basis = data.get("basis")
        basis_list = raw_basis if isinstance(raw_basis, list) else []
        return ParallelTaskRunResponse(
            run_id=str(data.get("run_id") or data.get("id") or ""),
            status=str(data.get("status") or "queued"),
            processor=str(data.get("processor") or processor),
            output=data.get("output"),
            basis=basis_list,
            raw=data,
        )

    async def get_task_run_result(
        self,
        run_id: str,
        *,
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
    ) -> ParallelTaskRunResponse:
        """Execute GET /v1/tasks/runs/{run_id} to retrieve task status and output."""
        safe_id = _sanitize_path_segment(run_id, "run_id")
        sku = "task:status"
        response = await self._request_with_accounting(
            method="GET",
            endpoint=f"/v1/tasks/runs/{safe_id}",
            sku=sku,
            estimated_cost_usd=ESTIMATED_SKU_COST_USD[sku],
            units=1.0,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"run_id": run_id.strip()},
        )
        data: dict[str, Any] = response.json()
        raw_basis = data.get("basis")
        basis_list = raw_basis if isinstance(raw_basis, list) else []
        return ParallelTaskRunResponse(
            run_id=str(data.get("run_id") or data.get("id") or run_id.strip()),
            status=str(data.get("status") or "running"),
            processor=str(data.get("processor") or "lite"),
            output=data.get("output"),
            basis=basis_list,
            raw=data,
        )

    async def create_findall_run(
        self,
        objective: str,
        match_limit: int = 10,
        generator: str = "base",
        twin_id: uuid.UUID | None = None,
        agent_run_id: uuid.UUID | None = None,
    ) -> ParallelFindAllResponse:
        """Execute POST /v1beta/findall/runs to discover matching public entities or filings."""
        cleaned_objective = objective.strip()
        if not cleaned_objective:
            raise ValueError("objective must be non-empty.")
        if match_limit < 1 or match_limit > 100:
            raise ValueError("match_limit must be between 1 and 100.")

        sku = f"findall:{generator}"
        est_cost = ESTIMATED_SKU_COST_USD.get(sku, 0.050)
        payload: dict[str, Any] = {
            "objective": cleaned_objective,
            "match_limit": match_limit,
            "generator": generator,
        }
        response = await self._post_with_accounting(
            endpoint="/v1beta/findall/runs",
            sku=sku,
            estimated_cost_usd=est_cost,
            units=float(match_limit),
            payload=payload,
            twin_id=twin_id,
            agent_run_id=agent_run_id,
            metadata={"generator": generator, "match_limit": match_limit},
        )
        data: dict[str, Any] = response.json()
        raw_matches = data.get("matches")
        matches_list = raw_matches if isinstance(raw_matches, list) else []
        return ParallelFindAllResponse(
            findall_id=str(data.get("findall_id") or data.get("run_id") or data.get("id") or ""),
            status=str(data.get("status") or "queued"),
            generator=str(data.get("generator") or generator),
            match_limit=int(data.get("match_limit") or match_limit),
            matches=matches_list,
            raw=data,
        )
