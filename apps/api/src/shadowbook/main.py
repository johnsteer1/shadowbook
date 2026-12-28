"""FastAPI application entrypoint for Shadowbook."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from shadowbook import __version__
from shadowbook.api.router import api_router
from shadowbook.config import get_settings
from shadowbook.db.session import dispose_engine
from shadowbook.telemetry import configure_telemetry


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Manage startup and shutdown lifecycle cleanly."""
    yield
    await dispose_engine()


def create_app(*, enable_telemetry: bool = True) -> FastAPI:
    """Create and configure the FastAPI application."""
    settings = get_settings()
    app = FastAPI(
        title="Shadowbook API",
        description="100% public-data Real Estate Deal Intelligence & Alt-Data Agent API.",
        version=__version__,
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(api_router)

    @app.get("/healthz", tags=["health"], include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok", "service": "shadowbook-api", "version": __version__}

    if enable_telemetry:
        configure_telemetry(app)

    return app


app = create_app()
