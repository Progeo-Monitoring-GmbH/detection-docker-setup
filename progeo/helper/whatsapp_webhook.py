"""WhatsApp Cloud API webhook: what became of our WhatsApp messages.

Meta calls GET/POST /api/whatsapp/webhook/ (v1/viewsets/whatsapp_viewset.py):

  GET   registering the callback URL in the Meta app: answers hub.challenge
        when hub.verify_token is settings.WHATSAPP_WEBHOOK_VERIFY_TOKEN
        (verify_subscription).
  POST  the events, signed by Meta: X-Hub-Signature-256 = "sha256=" +
        HMAC-SHA256(settings.WHATSAPP_APP_SECRET, raw body) (valid_signature).
        Without the app secret every post is refused.

Events (handle), field "messages" of the WhatsApp Business Account:
  statuses  sent / delivered / read / failed per message, by the id
            (wamid) send_message stored as OutboundMessage.message_id.
            "failed" marks the row bounced with Meta's error (the case
            protocol and the location timeline show it) and reaches its
            NotificationCase (notification_cases.note_bounce) - like a mail
            bounce. The other states change nothing.
  messages  what users write to the business number: logged only (no text).
            It opens Meta's 24h window, in which free text would be delivered;
            the alarm messages use the template anyway.

The time of the last event is kept in the cache (last_event_at), so the
Schnittstelle card shows whether the webhook is reached at all.
"""
import hashlib
import hmac

from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone

from progeo.helper.basics import elog, ilog, wlog

DB = "default"
LAST_EVENT_KEY = "whatsapp_webhook:last_event_at"
SIGNATURE_PREFIX = "sha256="
WEBHOOK_PATH = "/api/whatsapp/webhook/"
# Meta error codes a staff member can act on - shown with the error.
HINTS = {
    131026: "number not on WhatsApp, or the app is too old",
    131047: "more than 24h since the user wrote - only a template is delivered",
    131049: "held back by Meta (per-user message limit)",
    131056: "too many messages to this number in a short time",
    131042: "payment problem of the WhatsApp Business Account",
    131031: "the WhatsApp Business Account is locked",
    132000: "the template expects a different number of parameters",
    132001: "the template does not exist in this language",
    132005: "the template text is too long",
    132012: "the template parameters have the wrong format",
    132015: "the template is paused",
    132016: "the template is disabled",
}


# ---------------------------------------------------------------------------- authentication

def verify_subscription(params) -> str | None:
    """Meta's verification request: the challenge to answer, or None when
    the token is wrong (or none is configured)."""
    expected = settings.WHATSAPP_WEBHOOK_VERIFY_TOKEN
    token = str(params.get("hub.verify_token") or "")
    if not expected or params.get("hub.mode") != "subscribe" or not hmac.compare_digest(token, expected):
        return None
    return str(params.get("hub.challenge") or "")


def valid_signature(raw: bytes, header: str | None) -> bool:
    """Whether `raw` (the request body) is signed with the app secret."""
    secret = settings.WHATSAPP_APP_SECRET
    header = str(header or "").strip()
    if not secret or not header.startswith(SIGNATURE_PREFIX):
        return False
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header[len(SIGNATURE_PREFIX):].lower())


# ---------------------------------------------------------------------------- events

def handle(payload) -> dict:
    """Apply one webhook post. Returns counts {"statuses", "failed", "messages"}."""
    counts = {"statuses": 0, "failed": 0, "messages": 0}
    if not isinstance(payload, dict) or payload.get("object") != "whatsapp_business_account":
        return counts
    for entry in _dicts(payload.get("entry")):
        for change in _dicts(entry.get("changes")):
            if change.get("field") != "messages" or not isinstance(change.get("value"), dict):
                continue
            value = change["value"]
            for status in _dicts(value.get("statuses")):
                counts["statuses"] += 1
                counts["failed"] += 1 if apply_status(status) else 0
            for message in _dicts(value.get("messages")):
                counts["messages"] += 1
                ilog(f"WhatsApp message from {message.get('from')} ({message.get('type')}) received",
                     tag="[WHATSAPP]")
    cache.set(LAST_EVENT_KEY, timezone.now().isoformat(), None)
    return counts


def _dicts(value) -> list:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def failure_reason(errors) -> str:
    """Meta's error(s) of a failed message as one line, with a hint for the
    codes staff can act on."""
    parts = []
    for error in _dicts(errors):
        code = error.get("code")
        text = error.get("title") or error.get("message") or "error"
        details = (error.get("error_data") or {}).get("details") if isinstance(error.get("error_data"), dict) else None
        hint = HINTS.get(code) if isinstance(code, int) else None
        parts.append(f"WhatsApp {code}: {text}" + (f" - {details}" if details and details != text else "")
                     + (f" ({hint})" if hint else ""))
    return "; ".join(parts) or "WhatsApp: delivery failed"


def apply_status(status: dict) -> bool:
    """A delivery status of one message. True when it failed and our
    message was marked bounced."""
    from progeo.v1.models import OutboundMessage

    if status.get("status") != "failed" or not status.get("id"):
        return False
    reason = failure_reason(status.get("errors"))
    with transaction.atomic(using=DB):
        rows = list(
            OutboundMessage.objects.using(DB).select_for_update()
            .filter(channel=OutboundMessage.Channel.MESSENGER, message_id=str(status["id"]),
                    status=OutboundMessage.Status.SENT)
        )
        for row in rows:
            row.status = OutboundMessage.Status.BOUNCED
            row.bounced_at = timezone.now()
            row.bounce_reason = reason
            row.save(using=DB, update_fields=["status", "bounced_at", "bounce_reason"])
    if not rows:
        ilog(f"WhatsApp status 'failed' for unknown or already failed message {status['id']}: {reason}",
             tag="[WHATSAPP]")
        return False
    for row in rows:
        wlog(f"WhatsApp message to {row.recipient} not delivered: {reason}", tag="[WHATSAPP]")
        if row.case_id:
            try:
                from progeo.helper.notification_cases import note_bounce

                note_bounce(row)
            except Exception as exc:  # noqa: BLE001 - the failure itself is recorded
                elog(f"Could not note the failed WhatsApp message on case {row.case_id}: {exc}", tag="[WHATSAPP]")
    return True


# ---------------------------------------------------------------------------- status

def status() -> dict:
    """For the Schnittstelle card: the callback URL to enter at Meta, whether
    the env secrets are set and when the last event came in."""
    from progeo.helper.emailhelper import portal_url

    return {
        "url": portal_url(WEBHOOK_PATH),
        "verify_token_set": bool(settings.WHATSAPP_WEBHOOK_VERIFY_TOKEN),
        "app_secret_set": bool(settings.WHATSAPP_APP_SECRET),
        "last_event_at": cache.get(LAST_EVENT_KEY),
    }
