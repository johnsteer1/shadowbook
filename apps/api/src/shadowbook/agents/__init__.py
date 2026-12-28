"""Pydantic AI agent harness for Shadowbook."""

from shadowbook.agents.base import (
    build_model_settings,
    deserialize_messages,
    record_agent_run,
    serialize_messages,
)
from shadowbook.agents.deps import ShadowDeps
from shadowbook.agents.screener import (
    SCREENER_AGENT_NAME,
    build_screener_agent,
    run_public_screener,
)
from shadowbook.agents.tools import (
    extract_public_urls,
    launch_deep_research_task,
    register_parallel_tools,
    search_public_web,
)

__all__ = [
    "SCREENER_AGENT_NAME",
    "ShadowDeps",
    "build_model_settings",
    "build_screener_agent",
    "deserialize_messages",
    "extract_public_urls",
    "launch_deep_research_task",
    "record_agent_run",
    "register_parallel_tools",
    "run_public_screener",
    "search_public_web",
    "serialize_messages",
]
