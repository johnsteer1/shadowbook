"""Dependency container passed to all Pydantic AI agents."""

from __future__ import annotations

import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from shadowbook.config import Settings
from shadowbook.parallel.client import ParallelClient


@dataclass(slots=True)
class ShadowDeps:
    """Runtime dependencies injected into Pydantic AI agent runs."""

    db: AsyncSession
    parallel: ParallelClient
    settings: Settings
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
