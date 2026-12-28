"""Pydantic AI tool wrappers backed by ParallelClient with graceful error handling."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

import httpx
from pydantic_ai import Agent, RunContext

from shadowbook.agents.deps import ShadowDeps
from shadowbook.parallel import (
    AccountingUnavailableError,
    SpendCapExceededError,
)

_VALID_URL_SCHEMES = {"http", "https"}
_ALLOWED_SEARCH_MODES = {"turbo", "fast", "basic", "advanced"}
_ALLOWED_TASK_PROCESSORS = {"lite", "base", "core", "pro"}


def _is_valid_public_url(url: str) -> bool:
    candidate = url.strip()
    if not candidate or len(candidate) > 2048 or any(ch.isspace() for ch in candidate):
        return False
    parsed = urlsplit(candidate)
    return parsed.scheme.lower() in _VALID_URL_SCHEMES and bool(parsed.netloc)


async def _emit_citation(
    ctx: RunContext[ShadowDeps],
    *,
    title: str,
    url: str,
    excerpt: str,
) -> None:
    if ctx.deps.on_citation is None:
        return
    await ctx.deps.on_citation(
        {
            "title": title.strip() or url,
            "url": url,
            "excerpt": excerpt[:600],
        }
    )


async def search_public_web(
    ctx: RunContext[ShadowDeps],
    objective: str,
    search_queries: list[str],
    mode: str = "fast",
    max_results: int = 6,
) -> dict[str, Any]:
    """Search 100% public web sources (municipal filings, SEC reports, news, permits)."""
    resolved_mode = mode if mode in _ALLOWED_SEARCH_MODES else "fast"
    clamped_max = max(1, min(max_results, 12))
    try:
        response = await ctx.deps.parallel.search(
            objective=objective,
            search_queries=search_queries,
            mode=resolved_mode,
            max_results=clamped_max,
            twin_id=ctx.deps.twin_id,
            agent_run_id=ctx.deps.agent_run_id,
        )
    except SpendCapExceededError as exc:
        return {
            "ok": False,
            "error": "spend_cap_exceeded",
            "message": str(exc),
            "results": [],
        }
    except AccountingUnavailableError as exc:
        return {
            "ok": False,
            "error": "accounting_unavailable",
            "message": str(exc),
            "results": [],
        }
    except (httpx.HTTPError, ValueError) as exc:
        return {
            "ok": False,
            "error": type(exc).__name__,
            "message": str(exc),
            "results": [],
        }

    items: list[dict[str, Any]] = []
    for result in response.results:
        excerpt = " ".join(result.excerpts[:2]).strip()
        title = result.title or result.url
        items.append(
            {
                "url": result.url,
                "title": title,
                "publish_date": result.publish_date,
                "excerpts": result.excerpts[:3],
            }
        )
        await _emit_citation(ctx, title=title, url=result.url, excerpt=excerpt)

    return {
        "ok": True,
        "search_id": response.search_id,
        "result_count": len(items),
        "results": items,
    }


async def extract_public_urls(
    ctx: RunContext[ShadowDeps],
    urls: list[str],
    objective: str,
    full_content: bool = False,
) -> dict[str, Any]:
    """Extract structured public text from HTTP/HTTPS URLs (permits, SEC filings, press)."""
    safe_urls = [u.strip() for u in urls if _is_valid_public_url(u)][:10]
    if not safe_urls:
        return {
            "ok": False,
            "error": "invalid_urls",
            "message": "Provide at least one valid http:// or https:// public URL.",
            "results": [],
        }

    try:
        response = await ctx.deps.parallel.extract(
            urls=safe_urls,
            objective=objective,
            full_content=full_content,
            mode="fast",
            twin_id=ctx.deps.twin_id,
            agent_run_id=ctx.deps.agent_run_id,
        )
    except SpendCapExceededError as exc:
        return {
            "ok": False,
            "error": "spend_cap_exceeded",
            "message": str(exc),
            "results": [],
        }
    except AccountingUnavailableError as exc:
        return {
            "ok": False,
            "error": "accounting_unavailable",
            "message": str(exc),
            "results": [],
        }
    except (httpx.HTTPError, ValueError) as exc:
        return {
            "ok": False,
            "error": type(exc).__name__,
            "message": str(exc),
            "results": [],
        }

    items: list[dict[str, Any]] = []
    for doc in response.results:
        excerpt = (
            " ".join(doc.excerpts[:2]).strip()
            if doc.excerpts
            else (doc.full_content or "")[:600].strip()
        )
        title = doc.title or doc.url
        items.append(
            {
                "url": doc.url,
                "title": title,
                "publish_date": doc.publish_date,
                "excerpts": doc.excerpts[:3],
                "full_content": (doc.full_content or "")[:4000] if full_content else None,
            }
        )
        await _emit_citation(ctx, title=title, url=doc.url, excerpt=excerpt)

    return {
        "ok": True,
        "extract_id": response.extract_id,
        "result_count": len(items),
        "results": items,
        "errors": response.errors,
    }


async def launch_deep_research_task(
    ctx: RunContext[ShadowDeps],
    input_prompt: str,
    processor: str = "lite",
) -> dict[str, Any]:
    """Queue an asynchronous Parallel deep-research task for multi-source CRE verification."""
    resolved_processor = processor if processor in _ALLOWED_TASK_PROCESSORS else "lite"
    try:
        task_run = await ctx.deps.parallel.create_task_run(
            input_prompt=input_prompt,
            processor=resolved_processor,
            twin_id=ctx.deps.twin_id,
            agent_run_id=ctx.deps.agent_run_id,
        )
    except SpendCapExceededError as exc:
        return {
            "ok": False,
            "error": "spend_cap_exceeded",
            "message": str(exc),
        }
    except AccountingUnavailableError as exc:
        return {
            "ok": False,
            "error": "accounting_unavailable",
            "message": str(exc),
        }
    except (httpx.HTTPError, ValueError) as exc:
        return {
            "ok": False,
            "error": type(exc).__name__,
            "message": str(exc),
        }

    return {
        "ok": True,
        "run_id": task_run.run_id,
        "status": task_run.status,
        "processor": task_run.processor,
    }


def register_parallel_tools[OutputT](
    agent: Agent[ShadowDeps, OutputT],
    *,
    include_deep_research: bool = False,
) -> Agent[ShadowDeps, OutputT]:
    """Attach Parallel public web search and extraction (plus optional deep-research) tools."""
    agent.tool(search_public_web)
    agent.tool(extract_public_urls)
    if include_deep_research:
        agent.tool(launch_deep_research_task)
    return agent
