"""Application settings and environment configuration."""

from __future__ import annotations

import ssl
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
    # Monitors bill on every run, which the daily cap cannot see, so their number is limited too.
    max_active_parallel_monitors: int = Field(default=25, ge=0)

    app_access_code: str = Field(default="")
    webhook_secret: str = Field(default="")
    # Account secret from Parallel's Settings -> Webhooks page; verifies monitor callbacks.
    parallel_webhook_secret: str = Field(default="")
    allow_unsigned_webhooks_in_dev: bool = Field(default=False)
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


def _build_ssl_connect_arg(
    sslmode: str | None,
    *,
    sslrootcert: str | None,
    sslcert: str | None,
    sslkey: str | None,
) -> object | None:
    """Translate libpq SSL parameters into an asyncpg-compatible `ssl` connect arg."""
    mode = sslmode.lower() if sslmode else None
    has_cert_params = any([sslrootcert, sslcert, sslkey])

    if not has_cert_params:
        if mode is None:
            return None
        if mode == "disable":
            return False
        if mode in {"allow", "prefer", "require", "verify-ca", "verify-full"}:
            return mode
        return mode

    if mode == "disable":
        return False

    ctx = ssl.create_default_context(
        purpose=ssl.Purpose.SERVER_AUTH,
        cafile=sslrootcert,
    )
    if mode == "verify-full":
        ctx.check_hostname = True
        ctx.verify_mode = ssl.CERT_REQUIRED
    elif mode == "verify-ca":
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_REQUIRED
    else:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE

    if sslcert:
        ctx.load_cert_chain(certfile=sslcert, keyfile=sslkey)

    return ctx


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

    sslmode: str | None = None
    sslrootcert: str | None = None
    sslcert: str | None = None
    sslkey: str | None = None

    for key, value in query_pairs:
        lower_key = key.lower()
        if lower_key == "sslmode":
            sslmode = value
        elif lower_key == "sslrootcert":
            sslrootcert = value
        elif lower_key == "sslcert":
            sslcert = value
        elif lower_key == "sslkey":
            sslkey = value
        elif lower_key == "channel_binding":
            # asyncpg does not accept channel_binding as a URL query parameter.
            continue
        else:
            filtered_pairs.append((key, value))

    ssl_arg = _build_ssl_connect_arg(
        sslmode,
        sslrootcert=sslrootcert,
        sslcert=sslcert,
        sslkey=sslkey,
    )
    if ssl_arg is not None:
        connect_args["ssl"] = ssl_arg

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
