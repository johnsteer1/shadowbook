"""Shared Pydantic AI helpers: model settings, message serialization, and run persistence."""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel
from pydantic_ai import ModelMessage, ModelMessagesTypeAdapter
from pydantic_ai.settings import ModelSettings
from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.db.models import AgentRun, ApiUsageLedger


def build_model_settings(*, strong: bool = False) -> ModelSettings:
    """Return ModelSettings; strong OpenRouter models request medium reasoning."""
    if strong:
        return ModelSettings(
            temperature=0.2,
            extra_body={"reasoning": {"effort": "medium"}},
        )
    return ModelSettings(temperature=0.1)


def serialize_messages(messages: list[ModelMessage]) -> list[dict[str, Any]]:
    """Serialize Pydantic AI ModelMessage history into JSON-compatible dicts."""
    raw_bytes = ModelMessagesTypeAdapter.dump_json(messages)
    parsed: Any = json.loads(raw_bytes.decode("utf-8"))
    if isinstance(parsed, list):
        return parsed
    return []


def deserialize_messages(payload: list[dict[str, Any]]) -> list[ModelMessage]:
    """Rehydrate Pydantic AI ModelMessage history from stored JSON."""
    return list(ModelMessagesTypeAdapter.validate_python(payload))


def estimate_llm_cost_usd(model_name: str, input_tokens: int, output_tokens: int) -> float:
    """Estimate OpenRouter USD cost from token counts for live unit economics."""
    lower = model_name.lower()
    if "gemini" in lower or "strong" in lower:
        in_rate, out_rate = 1.25 / 1_000_000, 5.00 / 1_000_000
    else:
        in_rate, out_rate = 0.20 / 1_000_000, 0.60 / 1_000_000
    return round(input_tokens * in_rate + output_tokens * out_rate, 6)


async def record_agent_run(
    db: AsyncSession,
    *,
    agent_name: str,
    model_name: str,
    input_summary: str,
    output: BaseModel | dict[str, Any] | str | None,
    messages: list[ModelMessage],
    input_tokens: int = 0,
    output_tokens: int = 0,
    latency_ms: int = 0,
    status: str = "completed",
    error_message: str | None = None,
    twin_id: uuid.UUID | None = None,
    event_id: uuid.UUID | None = None,
) -> AgentRun:
    """Persist an AgentRun trace and matching OpenRouter ApiUsageLedger row."""
    output_json: dict[str, Any] | None
    if isinstance(output, BaseModel):
        output_json = output.model_dump(mode="json")
    elif isinstance(output, dict):
        output_json = output
    elif output is None:
        output_json = None
    else:
        output_json = {"text": str(output)}

    cost_usd = estimate_llm_cost_usd(model_name, input_tokens, output_tokens)
    now = datetime.now(tz=UTC)

    run = AgentRun(
        twin_id=twin_id,
        event_id=event_id,
        agent_name=agent_name,
        model_name=model_name,
        status=status,
        input_summary=input_summary[:2000],
        output_json=output_json,
        messages_json=serialize_messages(messages),
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        estimated_cost_usd=cost_usd,
        latency_ms=latency_ms,
        error_message=error_message,
        started_at=now,
        completed_at=now,
    )
    db.add(run)
    await db.flush()

    ledger = ApiUsageLedger(
        service="openrouter",
        endpoint=f"agent/{agent_name}",
        model_or_sku=model_name,
        twin_id=twin_id,
        agent_run_id=run.id,
        units=float(input_tokens + output_tokens),
        estimated_cost_usd=cost_usd,
        latency_ms=latency_ms,
        status_code=200 if status == "completed" else 500,
        metadata_json={"input_tokens": input_tokens, "output_tokens": output_tokens},
    )
    db.add(ledger)
    await db.flush()
    return run
