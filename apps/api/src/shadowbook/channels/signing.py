"""HMAC-SHA256 feedback token signing and verification for one-click email & Teams links."""

from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import uuid
from datetime import UTC, datetime
from urllib.parse import urlencode

from pydantic import BaseModel

from shadowbook.config import Settings

TOKEN_VERSION = "v1"
DEFAULT_FEEDBACK_TTL_SECONDS = 60 * 60 * 24 * 14  # 14 days
MAX_RATING_LENGTH = 32
MAX_CHANNEL_LENGTH = 32
MAX_RECIPIENT_LENGTH = 256


class InvalidFeedbackTokenError(ValueError):
    """Raised when a signed feedback token is malformed, tampered with, or expired."""


class FeedbackTokenPayload(BaseModel):
    """Verified payload extracted from an HMAC-signed feedback token."""

    rating: str
    channel: str
    twin_id: uuid.UUID | None = None
    event_id: uuid.UUID | None = None
    agent_run_id: uuid.UUID | None = None
    recipient: str | None = None
    issued_at: datetime
    expires_at: datetime


def _feedback_signing_key(settings: Settings) -> bytes:
    """Derive a domain-separated HMAC key for feedback tokens."""
    secret = settings.webhook_secret.strip() or settings.app_access_code.strip()
    if not secret:
        if settings.is_production:
            raise RuntimeError(
                "WEBHOOK_SECRET or APP_ACCESS_CODE must be configured in production "
                "for feedback token signing."
            )
        secret = "shadowbook-feedback-dev-key"
    return hashlib.sha256(f"shadowbook:feedback:{TOKEN_VERSION}:{secret}".encode()).digest()


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    if not encoded:
        raise InvalidFeedbackTokenError("Empty token segment.")
    padded = encoded + ("=" * (-len(encoded) % 4))
    try:
        return base64.urlsafe_b64decode(padded.encode("ascii"))
    except (ValueError, UnicodeEncodeError, binascii.Error) as exc:
        raise InvalidFeedbackTokenError("Malformed base64url feedback token.") from exc


def _coerce_optional_uuid(value: uuid.UUID | str | None, field_name: str) -> uuid.UUID | None:
    if value is None:
        return None
    if isinstance(value, uuid.UUID):
        return value
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError) as exc:
        raise InvalidFeedbackTokenError(f"Invalid UUID for {field_name}.") from exc


def sign_feedback_token(
    settings: Settings,
    *,
    rating: str,
    twin_id: uuid.UUID | str | None = None,
    event_id: uuid.UUID | str | None = None,
    agent_run_id: uuid.UUID | str | None = None,
    channel: str = "email",
    recipient: str | None = None,
    expires_in_seconds: int = DEFAULT_FEEDBACK_TTL_SECONDS,
    now: datetime | None = None,
) -> str:
    """Create a URL-safe HMAC-SHA256 signed token for one-click feedback links."""
    clean_rating = rating.strip().lower()
    if not clean_rating or len(clean_rating) > MAX_RATING_LENGTH:
        raise ValueError(f"rating must be between 1 and {MAX_RATING_LENGTH} characters.")

    clean_channel = channel.strip().lower()
    if not clean_channel or len(clean_channel) > MAX_CHANNEL_LENGTH:
        raise ValueError(f"channel must be between 1 and {MAX_CHANNEL_LENGTH} characters.")

    clean_recipient: str | None = None
    if recipient is not None:
        stripped_recipient = recipient.strip().lower()
        if stripped_recipient:
            if len(stripped_recipient) > MAX_RECIPIENT_LENGTH:
                raise ValueError(f"recipient must be at most {MAX_RECIPIENT_LENGTH} characters.")
            clean_recipient = stripped_recipient

    norm_twin_id = _coerce_optional_uuid(twin_id, "twin_id")
    norm_event_id = _coerce_optional_uuid(event_id, "event_id")
    norm_agent_run_id = _coerce_optional_uuid(agent_run_id, "agent_run_id")

    issued_dt = now or datetime.now(tz=UTC)
    if issued_dt.tzinfo is None:
        issued_dt = issued_dt.replace(tzinfo=UTC)
    issued_ts = int(issued_dt.timestamp())
    expires_ts = issued_ts + int(expires_in_seconds)

    payload: dict[str, str | int] = {
        "r": clean_rating,
        "ch": clean_channel,
        "iat": issued_ts,
        "exp": expires_ts,
    }
    if norm_twin_id is not None:
        payload["tid"] = str(norm_twin_id)
    if norm_event_id is not None:
        payload["eid"] = str(norm_event_id)
    if norm_agent_run_id is not None:
        payload["aid"] = str(norm_agent_run_id)
    if clean_recipient is not None:
        payload["rcpt"] = clean_recipient

    raw_json = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    payload_b64 = _b64url_encode(raw_json)
    signing_input = f"{TOKEN_VERSION}.{payload_b64}".encode()
    digest = hmac.new(_feedback_signing_key(settings), signing_input, hashlib.sha256).digest()
    sig_b64 = _b64url_encode(digest)
    return f"{TOKEN_VERSION}.{payload_b64}.{sig_b64}"


def verify_feedback_token(
    settings: Settings,
    token: str,
    *,
    now: datetime | None = None,
) -> FeedbackTokenPayload:
    """Validate HMAC-SHA256 signature and expiration timestamp of a feedback token."""
    raw_token = token.strip()
    parts = raw_token.split(".")
    if len(parts) != 3:
        raise InvalidFeedbackTokenError("Malformed feedback token format.")

    version, payload_b64, provided_sig_b64 = parts
    if version != TOKEN_VERSION or not payload_b64 or not provided_sig_b64:
        raise InvalidFeedbackTokenError("Unsupported or malformed feedback token.")

    signing_input = f"{version}.{payload_b64}".encode()
    expected_digest = hmac.new(
        _feedback_signing_key(settings), signing_input, hashlib.sha256
    ).digest()
    expected_sig_b64 = _b64url_encode(expected_digest)

    if not hmac.compare_digest(
        provided_sig_b64.encode("utf-8"),
        expected_sig_b64.encode("utf-8"),
    ):
        raise InvalidFeedbackTokenError("Invalid feedback token signature.")

    try:
        decoded_payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise InvalidFeedbackTokenError("Corrupted feedback token payload.") from exc

    if not isinstance(decoded_payload, dict):
        raise InvalidFeedbackTokenError("Invalid feedback token payload structure.")

    iat = decoded_payload.get("iat")
    exp = decoded_payload.get("exp")
    if isinstance(iat, bool) or not isinstance(iat, int):
        raise InvalidFeedbackTokenError("Invalid issued-at timestamp in feedback token.")
    if isinstance(exp, bool) or not isinstance(exp, int):
        raise InvalidFeedbackTokenError("Invalid expiration timestamp in feedback token.")

    current_dt = now or datetime.now(tz=UTC)
    if current_dt.tzinfo is None:
        current_dt = current_dt.replace(tzinfo=UTC)
    if int(current_dt.timestamp()) >= exp:
        raise InvalidFeedbackTokenError("Feedback token has expired.")

    raw_rating = decoded_payload.get("r")
    raw_channel = decoded_payload.get("ch")
    if (
        not isinstance(raw_rating, str)
        or not raw_rating.strip()
        or len(raw_rating.strip()) > MAX_RATING_LENGTH
    ):
        raise InvalidFeedbackTokenError("Invalid rating in feedback token.")
    if (
        not isinstance(raw_channel, str)
        or not raw_channel.strip()
        or len(raw_channel.strip()) > MAX_CHANNEL_LENGTH
    ):
        raise InvalidFeedbackTokenError("Invalid channel in feedback token.")

    raw_recipient = decoded_payload.get("rcpt")
    norm_recipient: str | None = None
    if raw_recipient is not None:
        if (
            not isinstance(raw_recipient, str)
            or not raw_recipient.strip()
            or len(raw_recipient.strip()) > MAX_RECIPIENT_LENGTH
        ):
            raise InvalidFeedbackTokenError("Invalid recipient in feedback token.")
        norm_recipient = raw_recipient.strip().lower()

    return FeedbackTokenPayload(
        rating=raw_rating.strip().lower(),
        channel=raw_channel.strip().lower(),
        twin_id=_coerce_optional_uuid(decoded_payload.get("tid"), "twin_id"),
        event_id=_coerce_optional_uuid(decoded_payload.get("eid"), "event_id"),
        agent_run_id=_coerce_optional_uuid(decoded_payload.get("aid"), "agent_run_id"),
        recipient=norm_recipient,
        issued_at=datetime.fromtimestamp(iat, tz=UTC),
        expires_at=datetime.fromtimestamp(exp, tz=UTC),
    )


def feedback_token_fingerprint(token: str) -> str:
    """Return a deterministic short fingerprint used for idempotent feedback persistence."""
    digest = hashlib.sha256(token.strip().encode("utf-8")).hexdigest()[:32]
    return f"token:{digest}"


def build_feedback_url(
    settings: Settings,
    *,
    rating: str,
    twin_id: uuid.UUID | str | None = None,
    event_id: uuid.UUID | str | None = None,
    agent_run_id: uuid.UUID | str | None = None,
    channel: str = "email",
    recipient: str | None = None,
    expires_in_seconds: int = DEFAULT_FEEDBACK_TTL_SECONDS,
) -> str:
    """Build a signed one-click feedback URL anchored to `settings.public_web_url`."""
    token = sign_feedback_token(
        settings,
        rating=rating,
        twin_id=twin_id,
        event_id=event_id,
        agent_run_id=agent_run_id,
        channel=channel,
        recipient=recipient,
        expires_in_seconds=expires_in_seconds,
    )
    base = settings.public_web_url.rstrip("/")
    query = urlencode({"token": token})
    return f"{base}/api/feedback?{query}"
