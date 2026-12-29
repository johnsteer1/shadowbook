"""60-Second Public Red-Team Screener Agent built with Pydantic AI."""

from __future__ import annotations

import asyncio
import contextlib
import time
from collections.abc import Awaitable, Callable

from pydantic_ai import Agent
from pydantic_ai.models import Model
from pydantic_ai.usage import RunUsage, UsageLimits

from shadowbook.agents.base import build_model_settings, record_agent_run
from shadowbook.agents.deps import ShadowDeps
from shadowbook.agents.tools import register_parallel_tools
from shadowbook.config import get_settings
from shadowbook.db.models import AgentRun
from shadowbook.schemas.screener import ScreenerReport, ScreenerRequest

SCREENER_AGENT_NAME = "public_screener"
SCREENER_TIMEOUT_SECONDS = 120.0
SCREENER_USAGE_LIMITS = UsageLimits(request_limit=8, tool_calls_limit=10)

SCREENER_INSTRUCTIONS = """\
You are Shadowbook's institutional Commercial Real Estate (CRE) Public Red-Team Screener.
Operate STRICTLY on 100% public data: municipal building permits, zoning dockets, SEC/EDGAR
filings, public REIT earnings commentary, CMBS special servicing notices, property tax rolls,
utility interconnection queues, and local labor/economic releases.

You screen ONE specific deal for ONE specific caller role and strategy — never a whole market,
sector, or bare ticker. Read the deal prompt, deal type, strategy, caller role, asset class,
market, and thesis angle carefully, then red-team that exact deal.

Workflow:
1. Issue a single parallel batch of 2-4 targeted `search_public_web` calls to test the deal's
   supply pipeline, demand/tenant health, municipal/regulatory friction, capital-markets/debt
   distress, and public REIT comps in the target submarket. Avoid extra follow-up search rounds
   unless a critical gap remains.
2. If the user supplies explicit public URLs, call `extract_public_urls` on them to inspect
   primary-source text directly.
3. Synthesize a rigorous, skeptical red-team `ScreenerReport`:
   - Set `deal_type`, `strategy`, and `role` to exactly the values supplied in the request.
   - Assign `verdict` (`proceed`, `caution`, or `pass`) and `conviction_score` (0-100).
   - List concrete `red_flags` with severity (`high`, `medium`, `low`) and verifiable `citation_url`
     taken ONLY from tool outputs (never fabricate URLs).
   - Propose 3-4 falsifiable `proposed_hypotheses` that pass the 4-part Hypothesis Quality Test
     below, each with calibrated `initial_prob` (0.0-1.0), `breach_threshold` (0.0-1.0),
     `direction` (`below` or `above`), and clear `rationale`.
   - Recommend 1-3 always-on `suggested_monitors` with concrete public-web queries and frequency.
   - Populate `public_citations` with the exact titles, URLs, and concise excerpts from sources
     retrieved during this run.

Hypothesis Quality Test — EVERY proposed hypothesis MUST pass all four parts:
1. Decision-Relevant: it must materially move valuation, sizing, capital structure, or a
   go/no-go decision for this deal. Drop trivia that would not change the investment decision.
2. Falsifiable: state a concrete measurable metric, an explicit numeric threshold, and a
   timeframe (and encode the threshold in `breach_threshold` and `direction`).
3. Observable in Public Data: the metric must be trackable through SEC filings, CMBS
   servicer/remittance reports, municipal permits, zoning or court dockets, public news, or
   public listings — never private or paywalled-only data.
4. Tied to Deal & Role: orient the hypothesis to the caller's `role` and `strategy`. The same
   public fact can be a tailwind or a headwind depending on the seat: rising CMBS delinquency
   and forced-seller stress is a tailwind for a `lender_note_buyer` or an opportunistic
   distressed buyer, but a headwind for a stabilized `equity_buyer` / `core` buyer. Calibrate
   `initial_prob`, `direction`, and `breach_threshold` to reflect that orientation.

If a tool reports `spend_cap_exceeded` or an upstream error, note the coverage limitation clearly
in `thesis_summary` and lower `conviction_score` accordingly rather than fabricating evidence.

Output formatting — write for an institutional reader scanning at speed, in clean markdown:
- `thesis_summary`: open with ONE **bold** takeaway sentence, then 2-4 short "- " bullets
  carrying the specific numbers, dates, filings, and entities behind the verdict. Never ship a
  dense unbroken paragraph.
- `red_flags[].detail`: lead with the concrete fact and figure; use short bullets when the risk
  has multiple moving parts (metric, threshold, timeframe, counterparty).
- `proposed_hypotheses[].rationale`: open with a **bold** one-sentence falsifiability claim,
  then 1-3 bullets tying the metric, threshold, timeframe, and public source together.
- Keep markdown light: bold lead-ins, "- " bullets, and inline numbers only — no headers,
  tables, or code fences.
"""

PhaseCallback = Callable[[str, str], Awaitable[None]]


def build_screener_agent(
    model: Model | str | None = None,
) -> Agent[ShadowDeps, ScreenerReport]:
    """Construct the Public Red-Team Screener Pydantic AI agent with bounded Parallel tools."""
    resolved_model: Model | str = model if model is not None else get_settings().llm_model_strong
    agent: Agent[ShadowDeps, ScreenerReport] = Agent(
        resolved_model,
        deps_type=ShadowDeps,
        output_type=ScreenerReport,
        instructions=SCREENER_INSTRUCTIONS,
    )
    return register_parallel_tools(agent, include_deep_research=False)


def build_screener_user_prompt(request: ScreenerRequest) -> str:
    """Build a structured user prompt from a validated ScreenerRequest."""
    lines = [
        f"Deal Prompt: {request.deal_prompt}",
        f"Deal Type: {request.deal_type}",
        f"Strategy: {request.strategy}",
        f"Caller Role: {request.role}",
        f"Asset Class: {request.asset_class}",
        f"Target Market: {request.market}",
        f"Public Thesis / Angle to Red-Team: {request.thesis_angle}",
    ]
    if request.scale_and_basis:
        lines.append(f"Deal Scale / Valuation Basis: {request.scale_and_basis}")
    if request.counterparty:
        lines.append(f"Counterparty: {request.counterparty}")
    if request.public_urls:
        formatted_urls = "\n".join(f"- {url}" for url in request.public_urls)
        lines.append(f"User-Supplied Public URLs to Extract:\n{formatted_urls}")
    lines.append(
        "Execute a 60-second public-data red-team screen using your Parallel tools and return "
        "the structured ScreenerReport."
    )
    return "\n".join(lines)


def _model_label(model: Model | str) -> str:
    if isinstance(model, str):
        return model
    model_name = getattr(model, "model_name", None)
    if isinstance(model_name, str) and model_name:
        return model_name
    return type(model).__name__


async def run_public_screener(
    request: ScreenerRequest,
    deps: ShadowDeps,
    *,
    model: Model | str | None = None,
    on_phase: PhaseCallback | None = None,
    timeout_seconds: float = SCREENER_TIMEOUT_SECONDS,
) -> tuple[ScreenerReport, AgentRun]:
    """Execute the Red-Team Screener agent and persist trace + usage to agent_runs."""
    resolved_model: Model | str = model if model is not None else deps.settings.llm_model_strong
    label = _model_label(resolved_model)
    agent = build_screener_agent(resolved_model)
    prompt = build_screener_user_prompt(request)
    input_summary = (
        f"[{request.deal_type}/{request.strategy}/{request.role}] "
        f"[{request.asset_class}] {request.deal_prompt} ({request.market})"
    )

    if on_phase is not None:
        await on_phase("searching", "Querying Parallel public web search and primary filings...")

    model_settings = build_model_settings(strong=True) if isinstance(resolved_model, str) else None
    run_usage = RunUsage()
    start = time.perf_counter()
    try:
        result = await asyncio.wait_for(
            agent.run(
                prompt,
                deps=deps,
                model_settings=model_settings,
                usage=run_usage,
                usage_limits=SCREENER_USAGE_LIMITS,
            ),
            timeout=timeout_seconds,
        )
    except Exception as exc:
        latency_ms = int((time.perf_counter() - start) * 1000)
        with contextlib.suppress(Exception):
            await record_agent_run(
                deps.db,
                agent_name=SCREENER_AGENT_NAME,
                model_name=label,
                input_summary=input_summary,
                output=None,
                messages=[],
                input_tokens=int(run_usage.input_tokens or 0),
                output_tokens=int(run_usage.output_tokens or 0),
                latency_ms=latency_ms,
                status="failed",
                error_message=f"{type(exc).__name__}: {exc}"[:1000],
                twin_id=deps.twin_id,
            )
        raise

    latency_ms = int((time.perf_counter() - start) * 1000)
    if on_phase is not None:
        await on_phase(
            "synthesizing",
            "Finalizing red-flag matrix, underwriting hypotheses, and public citations...",
        )

    usage = result.usage
    input_tokens = int(usage.input_tokens or 0)
    output_tokens = int(usage.output_tokens or 0)

    agent_run = await record_agent_run(
        deps.db,
        agent_name=SCREENER_AGENT_NAME,
        model_name=label,
        input_summary=input_summary,
        output=result.output,
        messages=result.all_messages(),
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=latency_ms,
        status="completed",
        twin_id=deps.twin_id,
    )
    return result.output, agent_run
