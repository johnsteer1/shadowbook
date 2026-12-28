"""Microsoft Graph Outlook mail adapter with safe dry-run and strict attachment rejection."""

from __future__ import annotations

import html
import re
from collections.abc import Mapping, Sequence
from types import TracebackType
from typing import Any
from urllib.parse import quote

import httpx
from pydantic import BaseModel

from shadowbook.channels.signing import build_feedback_url
from shadowbook.config import Settings
from shadowbook.schemas.channels import DeliveryResult, DigestAlertItem

ATTACHMENT_REJECTION_MESSAGE = (
    "Inbound email attachments are strictly rejected (100% public-data policy)."
)
GRAPH_TOKEN_BASE_URL = "https://login.microsoftonline.com"
GRAPH_API_BASE_URL = "https://graph.microsoft.com/v1.0"

_MAX_ATTACHMENT_SCAN_DEPTH = 12
_BINARY_ATTACHMENT_KEYS = frozenset({"files", "contentbytes", "mimecontent", "rawmime"})
_BODY_CONTENT_KEYS = frozenset({"bodytext", "bodyhtml", "bodypreview", "body", "content"})
_INLINE_ATTACHMENT_PATTERN = re.compile(
    r"data:[^;\s]+;base64,|content-disposition\s*:\s*attachment",
    re.IGNORECASE,
)


def _value_indicates_attachment(value: Any) -> bool:
    """Return True when a value on an attachment-related key indicates presence/count > 0."""
    if value is None:
        return False
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value > 0
    if isinstance(value, (bytes, bytearray)):
        return len(value) > 0
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return False
        if cleaned.lower() in {"false", "no", "none", "null", "[]", "{}"}:
            return False
        try:
            return float(cleaned) > 0
        except ValueError:
            return True
    if isinstance(value, (Mapping, Sequence, set, frozenset)):
        return len(value) > 0
    return bool(value)


def _scan_for_attachments(
    node: Any,
    *,
    depth: int = 0,
    max_depth: int = _MAX_ATTACHMENT_SCAN_DEPTH,
) -> bool:
    """Depth-bounded recursive inspection over nested mappings and sequences for attachments."""
    if depth > max_depth:
        # Fail closed on excessively nested payloads so obfuscation cannot bypass the guard.
        return True

    if isinstance(node, Mapping):
        for raw_key, value in node.items():
            key_lower = str(raw_key).strip().lower()
            key_compact = key_lower.replace("_", "").replace("-", "")

            if (
                "attachment" in key_lower or key_compact in _BINARY_ATTACHMENT_KEYS
            ) and _value_indicates_attachment(value):
                return True

            if (
                key_compact in _BODY_CONTENT_KEYS
                and isinstance(value, str)
                and _INLINE_ATTACHMENT_PATTERN.search(value)
            ):
                return True

            if _scan_for_attachments(value, depth=depth + 1, max_depth=max_depth):
                return True
        return False

    if isinstance(node, (set, frozenset)) or (
        isinstance(node, Sequence) and not isinstance(node, (str, bytes, bytearray))
    ):
        return any(
            _scan_for_attachments(item, depth=depth + 1, max_depth=max_depth) for item in node
        )

    return False


def check_inbound_mail_attachments(
    payload: Mapping[str, Any] | Sequence[Any] | BaseModel,
) -> bool:
    """Return True if an inbound email payload contains or indicates any attachments.

    Enforces Shadowbook's 100% public-data policy without ever accepting binary file uploads.
    """
    if isinstance(payload, BaseModel):
        # Check both Python field names and aliased Graph camelCase keys.
        return _scan_for_attachments(payload.model_dump()) or _scan_for_attachments(
            payload.model_dump(by_alias=True)
        )
    if isinstance(payload, Mapping) or (
        isinstance(payload, Sequence) and not isinstance(payload, (str, bytes, bytearray))
    ):
        return _scan_for_attachments(payload)
    return False


def render_digest_email(
    settings: Settings,
    *,
    subject: str,
    items: Sequence[DigestAlertItem],
    active_twins_count: int,
    breached_hypotheses_count: int,
    recent_alerts_count: int,
    recipient: str | None = None,
) -> tuple[str, str]:
    """Render an institutional HTML and plain-text daily digest with signed feedback links."""
    base_url = settings.public_web_url.rstrip("/")

    html_items: list[str] = []
    text_items: list[str] = []

    for item in items:
        sev = item.severity.upper()
        brief_url = (
            f"{base_url}/twins/{quote(item.twin_slug, safe='')}"
            if item.twin_slug
            else f"{base_url}/"
        )
        useful_url = build_feedback_url(
            settings,
            rating="useful",
            twin_id=item.twin_id,
            event_id=item.event_id,
            channel="email",
            recipient=recipient,
        )
        critical_url = build_feedback_url(
            settings,
            rating="critical_catch",
            twin_id=item.twin_id,
            event_id=item.event_id,
            channel="email",
            recipient=recipient,
        )
        noise_url = build_feedback_url(
            settings,
            rating="noise",
            twin_id=item.twin_id,
            event_id=item.event_id,
            channel="email",
            recipient=recipient,
        )

        facts_html = ""
        facts_text = ""
        if item.hypothesis_facts:
            fact_rows = "".join(
                "<li>"
                f"<strong>{html.escape(f.get('title', 'Impact'), quote=True)}:</strong> "
                f"{html.escape(f.get('value', ''), quote=True)}"
                "</li>"
                for f in item.hypothesis_facts
            )
            facts_html = f'<ul style="margin:8px 0;padding-left:18px;">{fact_rows}</ul>'
            facts_text = "\n".join(
                f"  - {f.get('title', 'Impact')}: {f.get('value', '')}"
                for f in item.hypothesis_facts
            )

        html_items.append(
            "<div style='border:1px solid #d4d4d8;border-radius:6px;"
            "padding:14px;margin-bottom:12px;'>"
            f"<div style='font-size:12px;color:#52525b;font-weight:600;'>"
            f"[{html.escape(sev, quote=True)}] {html.escape(item.twin_name, quote=True)}"
            "</div>"
            f"<h3 style='margin:6px 0 4px 0;font-size:15px;color:#09090b;'>"
            f"{html.escape(item.title, quote=True)}</h3>"
            f"<p style='margin:4px 0 8px 0;font-size:13px;color:#27272a;'>"
            f"{html.escape(item.summary, quote=True)}</p>"
            f"{facts_html}"
            "<div style='margin-top:10px;font-size:12px;'>"
            f"<a href='{html.escape(brief_url, quote=True)}'>Open Permalink Brief</a> | "
            f"<a href='{html.escape(useful_url, quote=True)}'>Useful</a> | "
            f"<a href='{html.escape(critical_url, quote=True)}'>Critical Catch</a> | "
            f"<a href='{html.escape(noise_url, quote=True)}'>Noise</a>"
            "</div>"
            "</div>"
        )

        text_block = (
            f"[{sev}] {item.twin_name} — {item.title}\n"
            f"{item.summary}\n"
            f"{facts_text + chr(10) if facts_text else ''}"
            f"Brief: {brief_url}\n"
            f"Feedback -> Useful: {useful_url} | "
            f"Critical Catch: {critical_url} | Noise: {noise_url}"
        )
        text_items.append(text_block)

    if not html_items:
        html_items.append(
            "<p style='font-size:13px;color:#52525b;'>"
            "No new threshold breaches or market alerts in this window."
            "</p>"
        )
        text_items.append("No new threshold breaches or market alerts in this window.")

    html_body = (
        "<!doctype html><html><body style='font-family:Inter,system-ui,sans-serif;color:#18181b;'>"
        f"<h2 style='margin-bottom:4px;'>{html.escape(subject, quote=True)}</h2>"
        "<p style='font-size:13px;color:#52525b;margin-top:0;'>"
        f"Active Twins: <strong>{active_twins_count}</strong> &middot; "
        f"Breached Hypotheses: <strong>{breached_hypotheses_count}</strong> &middot; "
        f"Recent Alerts: <strong>{recent_alerts_count}</strong>"
        "</p>"
        f"{''.join(html_items)}"
        "<p style='font-size:11px;color:#71717a;margin-top:18px;'>"
        "Shadowbook &mdash; 100% Public-Data Real Estate Deal Intelligence."
        "</p>"
        "</body></html>"
    )
    text_body = (
        f"{subject}\n"
        f"Active Twins: {active_twins_count} | "
        f"Breached Hypotheses: {breached_hypotheses_count} | "
        f"Recent Alerts: {recent_alerts_count}\n\n"
        + "\n\n".join(text_items)
        + "\n\nShadowbook — 100% Public-Data Real Estate Deal Intelligence."
    )
    return html_body, text_body


class GraphMailAdapter:
    """Async Microsoft Graph Mail sender with automatic safe dry-run when unconfigured."""

    def __init__(
        self,
        settings: Settings,
        http_client: httpx.AsyncClient | None = None,
    ) -> None:
        self._settings = settings
        self._owns_client = http_client is None
        self._http = http_client or httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=10.0),
        )

    @property
    def is_configured(self) -> bool:
        """Return True only when all required Azure Graph credentials and mailbox are set."""
        return all(
            [
                self._settings.azure_tenant_id.strip(),
                self._settings.azure_client_id.strip(),
                self._settings.azure_client_secret.strip(),
                self._settings.graph_mailbox_address.strip(),
            ]
        )

    async def aclose(self) -> None:
        """Close owned httpx client."""
        if self._owns_client:
            await self._http.aclose()

    async def __aenter__(self) -> GraphMailAdapter:
        return self

    async def __aexit__(
        self,
        _exc_type: type[BaseException] | None,
        _exc: BaseException | None,
        _tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def _acquire_access_token(self) -> str:
        """Acquire a Microsoft Graph OAuth2 client-credentials bearer token."""
        tenant = quote(self._settings.azure_tenant_id.strip(), safe="")
        token_url = f"{GRAPH_TOKEN_BASE_URL}/{tenant}/oauth2/v2.0/token"
        response = await self._http.post(
            token_url,
            data={
                "client_id": self._settings.azure_client_id.strip(),
                "client_secret": self._settings.azure_client_secret.strip(),
                "scope": "https://graph.microsoft.com/.default",
                "grant_type": "client_credentials",
            },
        )
        response.raise_for_status()
        body: dict[str, Any] = response.json()
        access_token = body.get("access_token")
        if not isinstance(access_token, str) or not access_token.strip():
            raise RuntimeError("Microsoft Graph OAuth2 response missing access_token.")
        return access_token

    async def send_mail(
        self,
        *,
        to_recipients: Sequence[str],
        subject: str,
        html_body: str,
        text_body: str | None = None,
    ) -> DeliveryResult:
        """Send an HTML email via Microsoft Graph or return a dry-run preview when unconfigured."""
        recipients = [addr.strip() for addr in to_recipients if addr and addr.strip()]
        target_label = ", ".join(recipients) if recipients else "unconfigured"

        if not self.is_configured:
            return DeliveryResult(
                channel="email",
                mode="dry_run",
                delivered=False,
                target=target_label,
                subject=subject,
                html_preview=html_body,
                text_preview=text_body,
                detail="Azure Graph mail credentials unset; dry-run digest preview generated.",
            )

        if not recipients:
            return DeliveryResult(
                channel="email",
                mode="live",
                delivered=False,
                target="none",
                subject=subject,
                html_preview=html_body,
                text_preview=text_body,
                detail="No email recipients configured; skipping sendMail.",
            )

        access_token = await self._acquire_access_token()
        mailbox = quote(self._settings.graph_mailbox_address.strip(), safe="")
        send_url = f"{GRAPH_API_BASE_URL}/users/{mailbox}/sendMail"
        payload = {
            "message": {
                "subject": subject,
                "body": {"contentType": "HTML", "content": html_body},
                "toRecipients": [{"emailAddress": {"address": addr}} for addr in recipients],
            },
            "saveToSentItems": True,
        }
        response = await self._http.post(
            send_url,
            headers={
                "Authorization": f"Bearer {access_token}",
                "Content-Type": "application/json",
            },
            json=payload,
        )
        response.raise_for_status()
        return DeliveryResult(
            channel="email",
            mode="live",
            delivered=True,
            target=target_label,
            status_code=response.status_code,
            subject=subject,
            html_preview=html_body,
            text_preview=text_body,
            detail="Delivered via Microsoft Graph sendMail.",
        )

    async def send_daily_digest(
        self,
        *,
        to_recipients: Sequence[str],
        subject: str,
        items: Sequence[DigestAlertItem],
        active_twins_count: int,
        breached_hypotheses_count: int,
        recent_alerts_count: int,
    ) -> DeliveryResult:
        """Render and send (or dry-run) the institutional daily deal intelligence digest.

        Mints per-recipient feedback tokens so distinct recipients never collide on
        token deduplication.
        """
        recipients = [addr.strip() for addr in to_recipients if addr and addr.strip()]
        if len(recipients) <= 1:
            single_recipient = recipients[0] if recipients else None
            html_body, text_body = render_digest_email(
                self._settings,
                subject=subject,
                items=items,
                active_twins_count=active_twins_count,
                breached_hypotheses_count=breached_hypotheses_count,
                recent_alerts_count=recent_alerts_count,
                recipient=single_recipient,
            )
            return await self.send_mail(
                to_recipients=recipients,
                subject=subject,
                html_body=html_body,
                text_body=text_body,
            )

        rendered: list[tuple[str, str, str]] = [
            (
                addr,
                *render_digest_email(
                    self._settings,
                    subject=subject,
                    items=items,
                    active_twins_count=active_twins_count,
                    breached_hypotheses_count=breached_hypotheses_count,
                    recent_alerts_count=recent_alerts_count,
                    recipient=addr,
                ),
            )
            for addr in recipients
        ]
        target_label = ", ".join(recipients)
        first_html, first_text = rendered[0][1], rendered[0][2]

        if not self.is_configured:
            return DeliveryResult(
                channel="email",
                mode="dry_run",
                delivered=False,
                target=target_label,
                subject=subject,
                html_preview=first_html,
                text_preview=first_text,
                detail=(
                    "Azure Graph mail credentials unset; dry-run digest preview generated "
                    f"for {len(recipients)} recipients."
                ),
            )

        access_token = await self._acquire_access_token()
        mailbox = quote(self._settings.graph_mailbox_address.strip(), safe="")
        send_url = f"{GRAPH_API_BASE_URL}/users/{mailbox}/sendMail"
        last_status_code: int | None = None

        for addr, html_body, _text_body in rendered:
            payload = {
                "message": {
                    "subject": subject,
                    "body": {"contentType": "HTML", "content": html_body},
                    "toRecipients": [{"emailAddress": {"address": addr}}],
                },
                "saveToSentItems": True,
            }
            response = await self._http.post(
                send_url,
                headers={
                    "Authorization": f"Bearer {access_token}",
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            response.raise_for_status()
            last_status_code = response.status_code

        return DeliveryResult(
            channel="email",
            mode="live",
            delivered=True,
            target=target_label,
            status_code=last_status_code,
            subject=subject,
            html_preview=first_html,
            text_preview=first_text,
            detail=(
                "Delivered personalized digest via Microsoft Graph sendMail "
                f"to {len(recipients)} recipients."
            ),
        )
