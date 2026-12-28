"""Pydantic AI agent harness for Shadowbook."""

from shadowbook.agents.base import (
    build_model_settings,
    deserialize_messages,
    record_agent_run,
    serialize_messages,
)
from shadowbook.agents.deps import ShadowDeps

__all__ = [
    "ShadowDeps",
    "build_model_settings",
    "deserialize_messages",
    "record_agent_run",
    "serialize_messages",
]
