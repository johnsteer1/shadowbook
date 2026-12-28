"""Parallel Web Systems API integration layer."""

from shadowbook.parallel.client import (
    ParallelClient,
    ParallelExtractResponse,
    ParallelMonitorResponse,
    ParallelSearchResponse,
    ParallelSearchResult,
    SpendCapExceededError,
)

__all__ = [
    "ParallelClient",
    "ParallelExtractResponse",
    "ParallelMonitorResponse",
    "ParallelSearchResponse",
    "ParallelSearchResult",
    "SpendCapExceededError",
]
