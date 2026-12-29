#!/usr/bin/env python3
"""Safely remove legacy fabricated showcase records from Shadowbook.

The original showcase seeder created fabricated twins, hypotheses, monitors,
events, alt-data snapshots, agent runs, usage-ledger rows, and feedback. This
script finds and (only with ``--confirm``) deletes those legacy records so the
database can be populated exclusively with real screen runs and promoted twins.

PublicEntity rows are never deleted.

Usage:
    uv run --project apps/api python scripts/wipe_showcase.py            # dry-run
    uv run --project apps/api python scripts/wipe_showcase.py --confirm  # execute
"""

from __future__ import annotations

import argparse
import asyncio
import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Any

from sqlalchemy import delete, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

# Shared with scripts/seed_showcase.py so a wipe and a seed cannot interleave on Postgres.
_SHOWCASE_LOCK_KEY = 738_219_402
_CHUNK_SIZE = 400

# Deterministic UUIDv5 namespace used by the original showcase seeder.
_LEGACY_SEED_NS = uuid.UUID("a3f5c8e2-4b91-4d70-9c11-7e2b9104d5a8")

_LEGACY_TWIN_SLUGS: tuple[str, ...] = (
    "sunbelt-multifamily-charlotte",
    "austin-industrial-logistics",
    "nova-hyperscale-datacenter",
    "manhattan-office-conversion",
    "phoenix-retail-power-center",
)

_LEGACY_MONITOR_PREFIX = "mon_showcase_"
_LEGACY_MONITOR_IDS: tuple[str, ...] = (
    "mon_showcase_charlotte_permits",
    "mon_showcase_charlotte_reit",
    "mon_showcase_austin_ind_permits",
    "mon_showcase_austin_semi",
    "mon_showcase_nova_scc",
    "mon_showcase_nova_zoning",
    "mon_showcase_nyc_467m",
    "mon_showcase_nyc_cmbs",
    "mon_showcase_phx_retail",
)

_LEGACY_EVENT_PREFIX = "evt_showcase_"
_LEGACY_EVENT_IDS: tuple[str, ...] = (
    "evt_showcase_charlotte_1",
    "evt_showcase_charlotte_2",
    "evt_showcase_charlotte_3",
    "evt_showcase_austin_1",
    "evt_showcase_austin_2",
    "evt_showcase_austin_3",
    "evt_showcase_nova_1",
    "evt_showcase_nova_2",
    "evt_showcase_nova_3",
    "evt_showcase_nyc_1",
    "evt_showcase_nyc_2",
    "evt_showcase_nyc_3",
    "evt_showcase_phx_1",
    "evt_showcase_phx_2",
    "evt_showcase_phx_3",
)

_LEGACY_ALT_DATA_SERIES: tuple[tuple[str, str, str, tuple[int, ...]], ...] = (
    (
        "permits",
        "Austin, TX",
        "Monthly Industrial Building Permits (k SF)",
        (60, 45, 30, 15, 3),
    ),
    (
        "zoning",
        "Northern Virginia",
        "Active Data Center Zoning & Substation Dockets",
        (60, 45, 30, 15, 3),
    ),
    (
        "sec_filings",
        "Phoenix, AZ",
        "Public REIT Cash Re-Leasing Spread (%)",
        (60, 45, 30, 15, 3),
    ),
    (
        "hiring_velocity",
        "Charlotte, NC",
        "Metro Professional & Tech Job Postings Index",
        (60, 45, 30, 15, 3),
    ),
    (
        "cmbs_distress",
        "New York, NY",
        "CBD Office CMBS Special Servicing Rate (%)",
        (60, 45, 30, 15, 3),
    ),
)

_LEGACY_AGENT_RUN_KEYS: tuple[str, ...] = (
    "run_screener_austin",
    "run_screener_nova",
    "run_screener_nyc",
    "run_triage_charlotte_permit",
    "run_brief_nyc_cmbs",
)

_LEGACY_PARALLEL_LEDGER_KEYS: tuple[str, ...] = (
    "par_search_austin",
    "par_extract_austin",
    "par_search_nova",
    "par_task_nyc",
    "par_monitor_charlotte",
)

_LEGACY_FEEDBACK_KEYS: tuple[str, ...] = (
    "fb_charlotte_permit",
    "fb_nyc_cmbs",
    "fb_austin_screen",
    "fb_phx_noise",
)


def _det_uuid(key: str) -> uuid.UUID:
    """Return the legacy deterministic UUIDv5 for a seeder key."""
    return uuid.uuid5(_LEGACY_SEED_NS, key)


def _as_sorted(values: set[uuid.UUID]) -> list[uuid.UUID]:
    return sorted(values, key=str)


def _chunked(
    values: Sequence[uuid.UUID], size: int = _CHUNK_SIZE
) -> Iterable[Sequence[uuid.UUID]]:
    for start in range(0, len(values), size):
        yield values[start : start + size]


def _json_flag_true(column: Any, key: str) -> Any:
    """Cross-dialect predicate matching a top-level JSON boolean flag == True."""
    return column[key].as_boolean().is_(True)


def _legacy_twin_ids() -> set[uuid.UUID]:
    return {_det_uuid(f"twin:{slug}") for slug in _LEGACY_TWIN_SLUGS}


def _legacy_monitor_ids() -> set[uuid.UUID]:
    return {_det_uuid(f"monitor:{pm_id}") for pm_id in _LEGACY_MONITOR_IDS}


def _legacy_event_ids() -> set[uuid.UUID]:
    return {_det_uuid(f"event:{ext_id}") for ext_id in _LEGACY_EVENT_IDS}


def _legacy_alt_snapshot_ids() -> set[uuid.UUID]:
    return {
        _det_uuid(f"alt:{signal_type}:{market}:{metric_name}:{days_ago}")
        for signal_type, market, metric_name, days in _LEGACY_ALT_DATA_SERIES
        for days_ago in days
    }


def _legacy_agent_run_ids() -> set[uuid.UUID]:
    return {_det_uuid(f"agent_run:{key}") for key in _LEGACY_AGENT_RUN_KEYS}


def _legacy_ledger_ids() -> set[uuid.UUID]:
    llm_ids = {_det_uuid(f"ledger_llm:{key}") for key in _LEGACY_AGENT_RUN_KEYS}
    parallel_ids = {
        _det_uuid(f"ledger_parallel:{key}") for key in _LEGACY_PARALLEL_LEDGER_KEYS
    }
    return llm_ids | parallel_ids


def _legacy_feedback_ids() -> set[uuid.UUID]:
    return {_det_uuid(f"feedback:{key}") for key in _LEGACY_FEEDBACK_KEYS}


@dataclass(slots=True)
class WipeSummary:
    """Counts of legacy showcase records found (dry-run) or deleted (confirm)."""

    dry_run: bool = True
    twins: int = 0
    hypotheses: int = 0
    hypothesis_history: int = 0
    monitors: int = 0
    events: int = 0
    alt_data_snapshots: int = 0
    agent_runs: int = 0
    api_usage_ledger: int = 0
    feedback: int = 0
    subscriptions: int = 0

    def total_records(self) -> int:
        return (
            self.twins
            + self.hypotheses
            + self.hypothesis_history
            + self.monitors
            + self.events
            + self.alt_data_snapshots
            + self.agent_runs
            + self.api_usage_ledger
            + self.feedback
            + self.subscriptions
        )


async def _select_ids(
    session: AsyncSession, model: Any, predicate: Any
) -> set[uuid.UUID]:
    result = await session.scalars(select(model.id).where(predicate))
    return set(result.all())


async def _delete_ids(session: AsyncSession, model: Any, ids: set[uuid.UUID]) -> None:
    if not ids:
        return
    for chunk in _chunked(_as_sorted(ids)):
        await session.execute(delete(model).where(model.id.in_(chunk)))


async def wipe_showcase_data(
    session: AsyncSession, *, dry_run: bool = True
) -> WipeSummary:
    """Find and optionally delete legacy showcase-seeded records.

    In dry-run mode (default) no writes occur and the returned counts reflect
    what would be removed. With ``dry_run=False`` rows are deleted in the
    current transaction; the caller is responsible for committing.

    PublicEntity rows are never selected or deleted.
    """
    from shadowbook.db.models import (
        AgentRun,
        AltDataSnapshot,
        ApiUsageLedger,
        Event,
        Feedback,
        Hypothesis,
        HypothesisHistory,
        Monitor,
        Subscription,
        Twin,
    )

    if not dry_run:
        bind = session.get_bind()
        if bind is not None and bind.dialect.name == "postgresql":
            await session.execute(
                text("SELECT pg_advisory_xact_lock(:key)"),
                {"key": _SHOWCASE_LOCK_KEY},
            )

    # 1. Showcase twins. Keep legacy IDs in scope below to catch orphaned rows
    # left behind if FK enforcement was off when a twin was previously removed.
    legacy_twin_ids = _legacy_twin_ids()
    twin_conditions: list[Any] = [
        Twin.is_showcase.is_(True),
        Twin.slug.in_(list(_LEGACY_TWIN_SLUGS)),
        _json_flag_true(Twin.metadata_json, "showcase_seeded"),
        Twin.id.in_(_as_sorted(legacy_twin_ids)),
    ]
    twin_ids = await _select_ids(session, Twin, or_(*twin_conditions))
    twin_scope_ids = twin_ids | legacy_twin_ids

    # 2. Monitors (twin-linked, mon_showcase_* prefix, config flag, or legacy id).
    monitor_conditions: list[Any] = [
        Monitor.parallel_monitor_id.like(f"{_LEGACY_MONITOR_PREFIX}%"),
        _json_flag_true(Monitor.config_json, "showcase_seeded"),
        Monitor.twin_id.in_(_as_sorted(twin_scope_ids)),
        Monitor.id.in_(_as_sorted(_legacy_monitor_ids())),
    ]
    monitor_ids = await _select_ids(session, Monitor, or_(*monitor_conditions))

    # 3. Events (twin-linked, showcase monitor, evt_showcase_* prefix, flag, or legacy id).
    event_conditions: list[Any] = [
        Event.external_id.like(f"{_LEGACY_EVENT_PREFIX}%"),
        _json_flag_true(Event.raw_payload, "showcase_seeded"),
        Event.twin_id.in_(_as_sorted(twin_scope_ids)),
        Event.id.in_(_as_sorted(_legacy_event_ids())),
    ]
    if monitor_ids:
        event_conditions.append(Event.monitor_id.in_(_as_sorted(monitor_ids)))
    event_ids = await _select_ids(session, Event, or_(*event_conditions))

    # 4. Hypotheses under showcase twins (legacy seed always linked them).
    hypothesis_conditions: list[Any] = [
        Hypothesis.twin_id.in_(_as_sorted(twin_scope_ids)),
    ]
    hypothesis_ids = await _select_ids(session, Hypothesis, or_(*hypothesis_conditions))

    # 5. Synthetic hypothesis history for showcase hypotheses or events.
    history_conditions: list[Any] = []
    if hypothesis_ids:
        history_conditions.append(
            HypothesisHistory.hypothesis_id.in_(_as_sorted(hypothesis_ids))
        )
    if event_ids:
        history_conditions.append(HypothesisHistory.event_id.in_(_as_sorted(event_ids)))
    history_ids = (
        await _select_ids(session, HypothesisHistory, or_(*history_conditions))
        if history_conditions
        else set()
    )

    # 6. Relative-date alt-data snapshots tagged showcase_seeded, twin-linked,
    # or carrying a legacy deterministic snapshot id.
    alt_conditions: list[Any] = [
        _json_flag_true(AltDataSnapshot.evidence_json, "showcase_seeded"),
        AltDataSnapshot.twin_id.in_(_as_sorted(twin_scope_ids)),
        AltDataSnapshot.id.in_(_as_sorted(_legacy_alt_snapshot_ids())),
    ]
    alt_ids = await _select_ids(session, AltDataSnapshot, or_(*alt_conditions))

    # 7. Seeded agent runs. AgentRun has no input_json column; match the legacy
    # deterministic run IDs plus twin/event links and output_json flag.
    run_conditions: list[Any] = [
        _json_flag_true(AgentRun.output_json, "showcase_seeded"),
        AgentRun.id.in_(_as_sorted(_legacy_agent_run_ids())),
        AgentRun.twin_id.in_(_as_sorted(twin_scope_ids)),
    ]
    if event_ids:
        run_conditions.append(AgentRun.event_id.in_(_as_sorted(event_ids)))
    agent_run_ids = await _select_ids(session, AgentRun, or_(*run_conditions))

    # 8. Synthetic API usage ledger rows.
    ledger_conditions: list[Any] = [
        _json_flag_true(ApiUsageLedger.metadata_json, "showcase_seeded"),
        ApiUsageLedger.id.in_(_as_sorted(_legacy_ledger_ids())),
        ApiUsageLedger.twin_id.in_(_as_sorted(twin_scope_ids)),
    ]
    if agent_run_ids:
        ledger_conditions.append(
            ApiUsageLedger.agent_run_id.in_(_as_sorted(agent_run_ids))
        )
    ledger_ids = await _select_ids(session, ApiUsageLedger, or_(*ledger_conditions))

    # 9. Synthetic calibration feedback. Feedback has no JSON metadata column;
    # match legacy deterministic IDs and links to showcase twins/events/runs.
    feedback_conditions: list[Any] = [
        Feedback.id.in_(_as_sorted(_legacy_feedback_ids())),
        Feedback.twin_id.in_(_as_sorted(twin_scope_ids)),
    ]
    if event_ids:
        feedback_conditions.append(Feedback.event_id.in_(_as_sorted(event_ids)))
    if agent_run_ids:
        feedback_conditions.append(Feedback.agent_run_id.in_(_as_sorted(agent_run_ids)))
    feedback_ids = await _select_ids(session, Feedback, or_(*feedback_conditions))

    # 10. Subscriptions attached to showcase twins (FK cascade, but explicit
    # deletion keeps behavior consistent when SQLite FK pragma is off).
    subscription_ids = await _select_ids(
        session,
        Subscription,
        Subscription.twin_id.in_(_as_sorted(twin_scope_ids)),
    )

    summary = WipeSummary(
        dry_run=dry_run,
        twins=len(twin_ids),
        hypotheses=len(hypothesis_ids),
        hypothesis_history=len(history_ids),
        monitors=len(monitor_ids),
        events=len(event_ids),
        alt_data_snapshots=len(alt_ids),
        agent_runs=len(agent_run_ids),
        api_usage_ledger=len(ledger_ids),
        feedback=len(feedback_ids),
        subscriptions=len(subscription_ids),
    )
    if dry_run:
        return summary

    # Delete dependents before parents so this works without relying on FK cascades.
    await _delete_ids(session, Feedback, feedback_ids)
    await _delete_ids(session, ApiUsageLedger, ledger_ids)
    await _delete_ids(session, AgentRun, agent_run_ids)
    await _delete_ids(session, HypothesisHistory, history_ids)
    await _delete_ids(session, Hypothesis, hypothesis_ids)
    await _delete_ids(session, AltDataSnapshot, alt_ids)
    await _delete_ids(session, Event, event_ids)
    await _delete_ids(session, Subscription, subscription_ids)
    await _delete_ids(session, Monitor, monitor_ids)
    await _delete_ids(session, Twin, twin_ids)
    await session.flush()
    return summary


def _parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Safely remove legacy fabricated showcase records from the configured "
            "Shadowbook database. Defaults to --dry-run; pass --confirm to execute."
        )
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--dry-run",
        action="store_true",
        help="Report matching showcase rows without deleting anything (default).",
    )
    mode.add_argument(
        "--confirm",
        action="store_true",
        help="Delete matching showcase rows inside a single transaction and commit.",
    )
    return parser.parse_args(argv)


def _format_summary(summary: WipeSummary) -> str:
    mode = "dry-run found" if summary.dry_run else "confirmed deleted"
    lines = [
        f"Shadowbook legacy showcase wipe — {mode}",
        f"  twins: {summary.twins}",
        f"  hypotheses: {summary.hypotheses}",
        f"  hypothesis_history: {summary.hypothesis_history}",
        f"  monitors: {summary.monitors}",
        f"  events: {summary.events}",
        f"  alt_data_snapshots: {summary.alt_data_snapshots}",
        f"  agent_runs: {summary.agent_runs}",
        f"  api_usage_ledger: {summary.api_usage_ledger}",
        f"  feedback: {summary.feedback}",
        f"  subscriptions: {summary.subscriptions}",
        f"  total: {summary.total_records()}",
        "  public_entities: untouched (never deleted)",
    ]
    if summary.dry_run:
        lines.append(
            "Dry-run only — no rows were deleted. Re-run with --confirm to execute the wipe."
        )
    return "\n".join(lines)


async def main(argv: Sequence[str] | None = None) -> int:
    from shadowbook.db.session import dispose_engine, get_session_factory

    args = _parse_args(argv)
    dry_run = not args.confirm
    factory = get_session_factory()
    try:
        async with factory() as session:
            summary = await wipe_showcase_data(session, dry_run=dry_run)
            if dry_run:
                await session.rollback()
            else:
                await session.commit()
        print(_format_summary(summary))
        return 0
    finally:
        await dispose_engine()


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
