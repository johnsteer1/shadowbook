"""Parallel Web Systems API integration layer."""

from shadowbook.parallel.client import (
    AccountingUnavailableError,
    ParallelClient,
    ParallelExtractResponse,
    ParallelMonitorResponse,
    ParallelSearchResponse,
    ParallelSearchResult,
    SpendCapExceededError,
)

__all__ = [
    "AccountingUnavailableError",
    "ParallelClient",
    "ParallelExtractResponse",
    "ParallelMonitorResponse",
    "ParallelSearchResponse",
    "ParallelSearchResult",
    "SpendCapExceededError",
]
