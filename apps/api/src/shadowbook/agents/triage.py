"""Webhook Triage Pydantic AI agent and hypothesis breach evaluation service."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from pydantic_ai import Agent
from pydantic_ai.models import Model
from pydantic_ai.usage import UsageLimits
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from shadowbook.agents.base import build_model_settings, record_agent_run
from shadowbook.agents.deps import ShadowDeps
from shadowbook.config import Settings
from shadowbook.db.base import utcnow
from shadowbook.db.models import AgentRun, Event, Hypothesis, HypothesisHistory, Twin
from shadowbook.parallel.client import ParallelClient
from shadowbook.schemas.triage import HypothesisProbabilityUpdate, TriageDecision

TRIAGE_USAGE_LIMITS = UsageLimits(request_limit=4, tool_calls_limit=0)
TRIAGE_TIMEOUT_SECONDS = 90.0

TRIAGE_INSTRUCTIONS = """\
You are Shadowbook's Always-On Real Estate Deal Intelligence Triage Agent.
You operate exclusively on 100% public data (municipal filings, zoning records, permits,
SEC disclosures, and public market releases).
Evaluate the incoming market signal against the Deal Digital Twin's underwriting hypotheses
and return a structured TriageDecision:
- `severity`: calibrated as 'info', 'watch', 'alert', or 'critical'.
- `summary`: crisp institutional markdown written for a fast-scrolling investment desk.
  Open with ONE sentence in **bold** carrying the takeaway, then 2-4 concise "- " bullet
  points naming the specific numbers, dates, filing or docket references, and entities that
  make the signal material. Never emit a dense unbroken paragraph.
- `material_impact`: boolean for whether the signal moves valuation, sizing, capital
  structure, or a go/no-go decision.
- `hypothesis_updates`: ONLY for hypotheses genuinely affected by the signal, referencing each
  hypothesis's exact UUID, an updated probability strictly in [0.0, 1.0], a grounded
  rationale in the same markdown style (**bold** takeaway sentence plus short bullets when the
  reasoning has multiple moving parts), and public source citations taken from the event.
- `recommended_action`: 1-2 crisp, directly actionable sentences for the investment team
  (what to re-underwrite, verify, or monitor next).
"""


class TriageTimeoutError(Exception):
    """Raised when the triage agent exceeds its wall-clock budget for an event."""


@dataclass(slots=True)
class TriageExecutionResult:
    """Outcome of triaging a monitor or deep-research event against a twin."""

    decision: TriageDecision
    agent_run: AgentRun
    updated_hypothesis_ids: list[uuid.UUID]
    breached_hypothesis_ids: list[uuid.UUID]


def evaluate_hypothesis_status(
    *,
    probability: float,
    breach_threshold: float,
    direction: str,
) -> str:
    """Determine whether a hypothesis probability breaches its configured threshold."""
    if direction == "below" and probability <= breach_threshold:
        return "breached"
    if direction == "above" and probability >= breach_threshold:
        return "breached"
    return "monitoring"


def build_triage_agent(model: Model | str) -> Agent[ShadowDeps, TriageDecision]:
    """Construct the textbook Pydantic AI triage agent."""
    return Agent(
        model,
        deps_type=ShadowDeps,
        output_type=TriageDecision,
        instructions=TRIAGE_INSTRUCTIONS,
    )


def _format_triage_prompt(twin: Twin, event: Event, hypotheses: list[Hypothesis]) -> str:
    """Render deterministic structured context for the triage agent prompt."""
    hyp_lines = []
    for hyp in hypotheses:
        hyp_lines.append(
            f"- id={hyp.id} | title={hyp.title} | category={hyp.category} | "
            f"current_prob={hyp.current_prob:.4f} | breach_threshold={hyp.breach_threshold:.4f} | "
            f"direction={hyp.direction} | status={hyp.status} | description={hyp.description}"
        )
    hypotheses_block = "\n".join(hyp_lines) if hyp_lines else "(no active hypotheses)"

    citations_json = json.dumps(event.citations[:10], ensure_ascii=False)
    payload_excerpt = json.dumps(event.raw_payload, ensure_ascii=False)[:2500]

    return (
        f"Deal Digital Twin:\n"
        f"- Name: {twin.name} (slug: {twin.slug})\n"
        f"- Asset Class: {twin.asset_class}\n"
        f"- Market: {twin.market}{f' / {twin.submarket}' if twin.submarket else ''}\n"
        f"- Thesis Summary: {twin.thesis_summary}\n\n"
        f"Active Underwriting Hypotheses:\n{hypotheses_block}\n\n"
        f"Incoming Public Signal Event:\n"
        f"- Source: {event.source}\n"
        f"- Title: {event.title}\n"
        f"- Summary: {event.summary}\n"
        f"- Occurred At: {event.occurred_at.isoformat()}\n"
        f"- Citations: {citations_json}\n"
        f"- Payload Excerpt: {payload_excerpt}\n\n"
        f"Assess materiality, assign severity, update any affected hypothesis probabilities using "
        f"their exact UUIDs, and specify the recommended action."
    )


def _model_label(model: Model | str) -> str:
    if isinstance(model, str):
        return model
    name = getattr(model, "model_name", None)
    return str(name) if name else type(model).__name__


def _sort_ts(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


async def triage_monitor_event(
    db: AsyncSession,
    parallel: ParallelClient,
    settings: Settings,
    event: Event,
    model_override: Model | str | None = None,
    timeout_seconds: float = TRIAGE_TIMEOUT_SECONDS,
) -> TriageExecutionResult:
    """Run the triage agent on an Event, update hypotheses + history, and persist AgentRun."""
    if event.twin_id is None:
        raise ValueError("Cannot triage an event that is not linked to a Deal Digital Twin.")

    stmt = select(Twin).where(Twin.id == event.twin_id).options(selectinload(Twin.hypotheses))
    twin = (await db.execute(stmt)).scalar_one_or_none()
    if twin is None:
        raise ValueError(f"Twin '{event.twin_id}' not found for event '{event.id}'.")

    active_hypotheses = sorted(
        [h for h in twin.hypotheses if h.status != "archived"],
        key=lambda item: _sort_ts(item.created_at),
    )
    prompt = _format_triage_prompt(twin, event, active_hypotheses)

    effective_model: Model | str = (
        model_override if model_override is not None else settings.llm_model_fast
    )
    model_name = _model_label(effective_model)
    agent = build_triage_agent(effective_model)
    deps = ShadowDeps(
        db=db,
        parallel=parallel,
        settings=settings,
        twin_id=twin.id,
        event_id=event.id,
    )

    start = time.perf_counter()
    try:
        run_result = await asyncio.wait_for(
            agent.run(
                prompt,
                deps=deps,
                model_settings=build_model_settings(strong=False),
                usage_limits=TRIAGE_USAGE_LIMITS,
            ),
            timeout=timeout_seconds,
        )
    except Exception as exc:
        latency_ms = int((time.perf_counter() - start) * 1000)
        event.triage_status = "failed"
        timed_out = isinstance(exc, TimeoutError)
        await record_agent_run(
            db,
            agent_name="triage",
            model_name=model_name,
            input_summary=f"Triage event '{event.title}' for twin '{twin.slug}'",
            output=None,
            messages=[],
            latency_ms=latency_ms,
            status="failed",
            error_message=(
                f"TimeoutError: triage exceeded {timeout_seconds:g}s"
                if timed_out
                else f"{type(exc).__name__}: {exc}"
            ),
            twin_id=twin.id,
            event_id=event.id,
        )
        await db.flush()
        if timed_out:
            raise TriageTimeoutError(
                f"Triage agent exceeded {timeout_seconds:g}s for event '{event.id}'."
            ) from exc
        raise

    latency_ms = int((time.perf_counter() - start) * 1000)
    decision: TriageDecision = run_result.output
    usage = run_result.usage
    input_tokens = int(getattr(usage, "input_tokens", 0) or 0)
    output_tokens = int(getattr(usage, "output_tokens", 0) or 0)

    # Deduplicate updates by hypothesis_id (deterministic last-wins) to prevent double-counting.
    deduped_updates: dict[uuid.UUID, HypothesisProbabilityUpdate] = {}
    for update in decision.hypothesis_updates:
        deduped_updates[update.hypothesis_id] = update

    target_ids = sorted(deduped_updates.keys())
    locked_hyps: dict[uuid.UUID, Hypothesis] = {}
    if target_ids:
        lock_stmt = (
            select(Hypothesis)
            .where(
                Hypothesis.twin_id == twin.id,
                Hypothesis.id.in_(target_ids),
                Hypothesis.status != "archived",
            )
            .order_by(Hypothesis.id)
        )
        bind = db.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            lock_stmt = lock_stmt.with_for_update()
        locked_rows = (
            (await db.execute(lock_stmt.execution_options(populate_existing=True))).scalars().all()
        )
        locked_hyps = {h.id: h for h in locked_rows}

    updated_ids: list[uuid.UUID] = []
    breached_ids: list[uuid.UUID] = []
    hypothesis_deltas: list[dict[str, Any]] = []
    now = utcnow()

    for hyp_id in target_ids:
        hyp = locked_hyps.get(hyp_id)
        if hyp is None:
            continue
        update = deduped_updates[hyp_id]

        previous_prob = float(hyp.current_prob)
        clamped_prob = round(max(0.0, min(1.0, float(update.new_prob))), 4)
        delta = round(clamped_prob - previous_prob, 4)

        hyp.current_prob = clamped_prob
        hyp.status = evaluate_hypothesis_status(
            probability=clamped_prob,
            breach_threshold=float(hyp.breach_threshold),
            direction=hyp.direction,
        )
        hyp.evidence_summary = update.rationale
        hyp.updated_at = now

        history_row = HypothesisHistory(
            hypothesis_id=hyp.id,
            event_id=event.id,
            previous_prob=previous_prob,
            new_prob=clamped_prob,
            delta=delta,
            rationale=update.rationale,
            citations=[citation.model_dump(mode="json") for citation in update.citations],
            recorded_at=now,
        )
        db.add(history_row)
        updated_ids.append(hyp.id)
        hypothesis_deltas.append(
            {
                "hypothesis_id": str(hyp.id),
                "hypothesis_title": hyp.title,
                "previous_prob": previous_prob,
                "new_prob": clamped_prob,
                "delta": delta,
                "status": hyp.status,
            }
        )
        if hyp.status == "breached":
            breached_ids.append(hyp.id)

    event.triage_status = "triaged"
    event.severity = decision.severity
    # The triage summary is canonical display copy; raw search excerpts stay in raw_payload.
    event.summary = decision.summary
    # Rebind a fresh dict so SQLAlchemy always detects the JSONB mutation.
    payload = dict(event.raw_payload or {})
    payload["triage"] = {
        "summary": decision.summary,
        "recommended_action": decision.recommended_action,
        "material_impact": decision.material_impact,
        "hypothesis_deltas": hypothesis_deltas,
    }
    event.raw_payload = payload
    twin.updated_at = now

    agent_run = await record_agent_run(
        db,
        agent_name="triage",
        model_name=model_name,
        input_summary=f"Triage event '{event.title}' for twin '{twin.slug}'",
        output=decision,
        messages=run_result.all_messages(),
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        latency_ms=latency_ms,
        status="completed",
        twin_id=twin.id,
        event_id=event.id,
    )
    await db.flush()

    return TriageExecutionResult(
        decision=decision,
        agent_run=agent_run,
        updated_hypothesis_ids=updated_ids,
        breached_hypothesis_ids=breached_ids,
    )
