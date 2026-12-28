"""FastAPI SSE route and recent history endpoint for the 60-Second Public Red-Team Screener."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from typing import Any

from fastapi import APIRouter, Depends, Query, Request
from pydantic import ValidationError
from pydantic_ai.models import Model
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sse_starlette.event import ServerSentEvent
from sse_starlette.sse import EventSourceResponse

from shadowbook.agents.deps import ShadowDeps
from shadowbook.agents.screener import SCREENER_AGENT_NAME, run_public_screener
from shadowbook.api.auth import require_paid_access
from shadowbook.api.dependencies import get_accounting_session_factory
from shadowbook.config import Settings, get_settings
from shadowbook.db.models import AgentRun
from shadowbook.db.session import get_db
from shadowbook.parallel import ParallelClient, SpendCapExceededError
from shadowbook.schemas.screener import (
    RecentScreenItem,
    RecentScreensResponse,
    ScreenerReport,
    ScreenerRequest,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/screen", tags=["screener"])


def get_screener_model(settings: Settings = Depends(get_settings)) -> Model | str:
    """Resolve the LLM model for the public screener (overridable in tests)."""
    return settings.llm_model_strong


@router.get("/recent", response_model=RecentScreensResponse, operation_id="listRecentScreens")
async def list_recent_screens(
    limit: int = Query(default=10, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
) -> RecentScreensResponse:
    """Return recent completed public screener runs (read-only, open to all visitors)."""
    stmt = (
        select(AgentRun)
        .where(
            AgentRun.agent_name == SCREENER_AGENT_NAME,
            AgentRun.status == "completed",
        )
        .order_by(desc(AgentRun.started_at))
        .limit(limit)
    )
    runs = list((await db.execute(stmt)).scalars().all())

    items: list[RecentScreenItem] = []
    for run in runs:
        parsed_report: ScreenerReport | None = None
        if isinstance(run.output_json, dict):
            try:
                parsed_report = ScreenerReport.model_validate(run.output_json)
            except ValidationError:
                parsed_report = None

        items.append(
            RecentScreenItem(
                id=run.id,
                agent_name=run.agent_name,
                model_name=run.model_name,
                status=run.status,
                input_summary=run.input_summary,
                report=parsed_report,
                input_tokens=run.input_tokens,
                output_tokens=run.output_tokens,
                estimated_cost_usd=run.estimated_cost_usd,
                latency_ms=run.latency_ms,
                started_at=run.started_at,
                completed_at=run.completed_at,
            )
        )

    return RecentScreensResponse(items=items, total=len(items))


@router.post(
    "",
    operation_id="screenPublicDeal",
    dependencies=[Depends(require_paid_access)],
    responses={
        200: {
            "description": "Server-Sent Events stream of phase, citation, report, done, or error.",
            "content": {"text/event-stream": {"schema": {"type": "string"}}},
        },
        401: {"description": "Paid trigger requires valid Shadowbook access cookie."},
    },
)
async def screen_public_deal(
    payload: ScreenerRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    accounting_session_factory: async_sessionmaker[AsyncSession] | None = Depends(
        get_accounting_session_factory
    ),
    settings: Settings = Depends(get_settings),
    model: Model | str = Depends(get_screener_model),
) -> EventSourceResponse:
    """Stream a live 60-second public-data red-team screen over Server-Sent Events."""

    async def event_stream() -> AsyncIterator[ServerSentEvent]:
        queue: asyncio.Queue[tuple[str, dict[str, Any]] | None] = asyncio.Queue()
        seen_urls: set[str] = set()
        parallel = ParallelClient(
            db=db,
            accounting_session_factory=accounting_session_factory,
            settings=settings,
        )

        async def emit(event_name: str, data: dict[str, Any]) -> None:
            await queue.put((event_name, data))

        async def on_phase(phase: str, message: str) -> None:
            await emit("phase", {"phase": phase, "message": message})

        async def on_citation(citation: dict[str, Any]) -> None:
            url = str(citation.get("url") or "").strip()
            if not url or url in seen_urls:
                return
            seen_urls.add(url)
            await emit(
                "citation",
                {
                    "title": str(citation.get("title") or url),
                    "url": url,
                    "excerpt": str(citation.get("excerpt") or ""),
                },
            )

        async def _worker() -> None:
            try:
                await emit(
                    "phase",
                    {
                        "phase": "initializing",
                        "message": "Initializing 100% public-data red-team brief...",
                    },
                )
                deps = ShadowDeps(
                    db=db,
                    parallel=parallel,
                    settings=settings,
                    on_citation=on_citation,
                )
                report, agent_run = await run_public_screener(
                    payload,
                    deps,
                    model=model,
                    on_phase=on_phase,
                )
                await db.commit()

                for citation in report.public_citations:
                    await on_citation(
                        {
                            "title": citation.title,
                            "url": citation.url,
                            "excerpt": citation.excerpt,
                        }
                    )

                await emit(
                    "report",
                    {
                        "agent_run_id": str(agent_run.id),
                        "report": report.model_dump(mode="json"),
                    },
                )
                await emit(
                    "done",
                    {
                        "agent_run_id": str(agent_run.id),
                        "latency_ms": agent_run.latency_ms,
                        "estimated_cost_usd": agent_run.estimated_cost_usd,
                        "input_tokens": agent_run.input_tokens,
                        "output_tokens": agent_run.output_tokens,
                        "status": agent_run.status,
                    },
                )
            except SpendCapExceededError as exc:
                with contextlib.suppress(Exception):
                    await db.commit()
                await emit(
                    "error",
                    {
                        "code": "spend_cap_exceeded",
                        "message": str(exc),
                    },
                )
            except asyncio.CancelledError:
                with contextlib.suppress(Exception):
                    await db.rollback()
                raise
            except TimeoutError:
                logger.warning("Public red-team screener run timed out")
                with contextlib.suppress(Exception):
                    await db.commit()
                await emit(
                    "error",
                    {
                        "code": "screener_timeout",
                        "message": (
                            "Public screening timed out while synthesizing the report. Retry."
                        ),
                    },
                )
            except Exception:
                logger.exception("Public red-team screener run failed")
                with contextlib.suppress(Exception):
                    await db.commit()
                await emit(
                    "error",
                    {
                        "code": "screener_failed",
                        "message": "Public screening failed due to an upstream error. Retry.",
                    },
                )
            finally:
                await parallel.aclose()
                await queue.put(None)

        worker_task = asyncio.create_task(_worker())
        try:
            while True:
                if await request.is_disconnected():
                    worker_task.cancel()
                    break
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=1.0)
                except TimeoutError:
                    continue
                if item is None:
                    break
                event_name, data = item
                yield ServerSentEvent(event=event_name, data=json.dumps(data))
        finally:
            if not worker_task.done():
                worker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await worker_task

    return EventSourceResponse(event_stream())
