"""Root API router aggregating domain route modules."""

from __future__ import annotations

from fastapi import APIRouter

from shadowbook.api.routes import (
    auth,
    briefs,
    channels,
    evals,
    health,
    jobs,
    radar,
    screener,
    twins,
    webhooks_parallel,
)

api_router = APIRouter(prefix="/api")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(screener.router)
api_router.include_router(twins.router)
api_router.include_router(webhooks_parallel.router)
api_router.include_router(radar.router)
api_router.include_router(evals.router)
api_router.include_router(briefs.router)
api_router.include_router(channels.router)
api_router.include_router(jobs.router)
