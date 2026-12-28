"""Application settings and environment configuration."""

from __future__ import annotations

from functools import lru_cache
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=(".env", ".env.local", "../../.env", "../../.env.local"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    environment: str = Field(default="development")
    database_url: str = Field(
        default="postgresql+asyncpg://postgres:postgres@localhost:5432/shadowbook"
    )
    openrouter_api_key: str = Field(default="")
    llm_model_strong: str = Field(default="openrouter:google/gemini-4-neon")
    llm_model_fast: str = Field(default="openrouter:deepseek/deepseek-v4.1-flash-1214")

    parallel_api_key: str = Field(default="")
    parallel_base_url: str = Field(default="https://api.parallel.ai")
    parallel_daily_spend_cap_usd: float = Field(default=25.0, ge=0.0)

    app_access_code: str = Field(default="")
    webhook_secret: str = Field(default="")
    logfire_token: str = Field(default="")

    public_web_url: str = Field(default="http://localhost:3000")
    cors_origins: str = Field(default="http://localhost:3000")

    # Optional Phase 2 integrations (safe dry-run when unset)
    azure_tenant_id: str = Field(default="")
    azure_client_id: str = Field(default="")
    azure_client_secret: str = Field(default="")
    graph_mailbox_address: str = Field(default="")
    teams_webhook_url: str = Field(default="")

    @property
    def cors_origin_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]

    @property
    def is_production(self) -> bool:
        return self.environment.lower() == "production"


def normalize_async_database_url(database_url: str) -> tuple[str, dict[str, Any]]:
    """Convert Postgres URLs (including Neon) into asyncpg-compatible URL and connect_args."""
    if database_url.startswith("sqlite"):
        return database_url, {}

    url = database_url
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://") :]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://") :]

    parts = urlsplit(url)
    query_pairs = parse_qsl(parts.query, keep_blank_values=True)
    connect_args: dict[str, Any] = {}
    filtered_pairs: list[tuple[str, str]] = []

    for key, value in query_pairs:
        lower_key = key.lower()
        if lower_key == "sslmode":
            if value.lower() in {"require", "verify-ca", "verify-full", "prefer"}:
                connect_args["ssl"] = "require"
            elif value.lower() == "disable":
                connect_args["ssl"] = False
        elif lower_key == "channel_binding":
            # asyncpg does not accept channel_binding as a URL query parameter.
            continue
        else:
            filtered_pairs.append((key, value))

    cleaned_url = urlunsplit(
        (
            parts.scheme,
            parts.netloc,
            parts.path,
            urlencode(filtered_pairs),
            parts.fragment,
        )
    )
    return cleaned_url, connect_args


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
