"""Outbound and inbound delivery channel adapters (Outlook Graph Mail, Microsoft Teams, HMAC)."""

from shadowbook.channels.graph_mail import (
    ATTACHMENT_REJECTION_MESSAGE,
    GraphMailAdapter,
    check_inbound_mail_attachments,
    render_digest_email,
)
from shadowbook.channels.signing import (
    DEFAULT_FEEDBACK_TTL_SECONDS,
    FeedbackTokenPayload,
    InvalidFeedbackTokenError,
    build_feedback_url,
    feedback_token_fingerprint,
    sign_feedback_token,
    verify_feedback_token,
)
from shadowbook.channels.teams import (
    ADAPTIVE_CARD_VERSION,
    TeamsAdapter,
    build_alert_card,
    wrap_teams_webhook_payload,
)

__all__ = [
    "ADAPTIVE_CARD_VERSION",
    "ATTACHMENT_REJECTION_MESSAGE",
    "DEFAULT_FEEDBACK_TTL_SECONDS",
    "FeedbackTokenPayload",
    "GraphMailAdapter",
    "InvalidFeedbackTokenError",
    "TeamsAdapter",
    "build_alert_card",
    "build_feedback_url",
    "check_inbound_mail_attachments",
    "feedback_token_fingerprint",
    "render_digest_email",
    "sign_feedback_token",
    "verify_feedback_token",
    "wrap_teams_webhook_payload",
]
