"""WhatsApp webhook (helper/whatsapp_webhook.py, v1/viewsets/whatsapp_viewset.py):
Meta's verification, the signature check, failed deliveries as bounces that
reach their NotificationCase, and the status for the Schnittstelle card."""
import hashlib
import hmac
import json
from datetime import timedelta

import pytest
from django.core.cache import cache
from django.utils import timezone

from progeo.helper import whatsapp_webhook
from progeo.tests import factories as f
from progeo.v1.models import NotificationCase, OutboundMessage

URL = "/api/whatsapp/webhook/"
SECRET = "app-secret-4711"
TOKEN = "verify-me-4711"


@pytest.fixture(autouse=True)
def webhook_settings(settings):
    settings.WHATSAPP_APP_SECRET = SECRET
    settings.WHATSAPP_WEBHOOK_VERIFY_TOKEN = TOKEN
    cache.delete(whatsapp_webhook.LAST_EVENT_KEY)
    return settings


def _sign(raw: bytes, secret=SECRET) -> str:
    return "sha256=" + hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()


def _post(client, payload, signature=None):
    raw = json.dumps(payload).encode()
    headers = {} if signature is False else {"HTTP_X_HUB_SIGNATURE_256": signature or _sign(raw)}
    return client.generic("POST", URL, data=raw, content_type="application/json", **headers)


def _statuses(*statuses):
    return {"object": "whatsapp_business_account", "entry": [{"id": "WABA", "changes": [{
        "field": "messages",
        "value": {"messaging_product": "whatsapp", "metadata": {"phone_number_id": "1234"},
                  "statuses": list(statuses)},
    }]}]}


def _failed(wamid, code=131026, title="Message undeliverable", details=None):
    error = {"code": code, "title": title}
    if details:
        error["error_data"] = {"details": details}
    return {"id": wamid, "status": "failed", "timestamp": "1765000000", "recipient_id": "4915112345",
            "errors": [error]}


def _sent_row(wamid, case_id=None, recipient="+4915112345"):
    return OutboundMessage.objects.using(f.DB).create(
        channel="messenger", status="sent", recipient=recipient, actual_recipient=recipient, category="alarm",
        subject="[WhatsApp] ProGeo Alarm", message_id=wamid, case_id=case_id,
    )


# -- verification ------------------------------------------------------------

def test_verification_answers_the_challenge_only_with_the_token(client, webhook_settings):
    ok = client.get(URL, {"hub.mode": "subscribe", "hub.verify_token": TOKEN, "hub.challenge": "1158201444"})
    assert ok.status_code == 200 and ok.content == b"1158201444"

    wrong = client.get(URL, {"hub.mode": "subscribe", "hub.verify_token": "guess", "hub.challenge": "1"})
    assert wrong.status_code == 403

    webhook_settings.WHATSAPP_WEBHOOK_VERIFY_TOKEN = ""
    unset = client.get(URL, {"hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1"})
    assert unset.status_code == 403


# -- signature ---------------------------------------------------------------

def test_posts_without_a_valid_signature_are_refused(client, webhook_settings):
    row = _sent_row("wamid.A")
    payload = _statuses(_failed("wamid.A"))

    assert _post(client, payload, signature=False).status_code == 403
    assert _post(client, payload, signature="sha256=" + "0" * 64).status_code == 403
    raw = json.dumps(payload).encode()
    assert _post(client, payload, signature=_sign(raw, secret="other")).status_code == 403
    # Without an app secret nothing is accepted - not even a "signed" post.
    webhook_settings.WHATSAPP_APP_SECRET = ""
    assert _post(client, payload, signature=_sign(raw, secret="")).status_code == 403

    row.refresh_from_db()
    assert row.status == "sent"


# -- statuses ----------------------------------------------------------------

def test_a_failed_delivery_marks_the_message_bounced_with_metas_reason(client):
    row = _sent_row("wamid.B")

    response = _post(client, _statuses(_failed("wamid.B", details="Message failed to send.")))

    assert response.status_code == 200
    row.refresh_from_db()
    assert row.status == "bounced" and row.bounced_at is not None
    assert row.bounce_reason == ("WhatsApp 131026: Message undeliverable - Message failed to send. "
                                 "(number not on WhatsApp, or the app is too old)")
    assert whatsapp_webhook.status()["last_event_at"] is not None


def test_delivered_and_read_change_nothing_and_unknown_ids_are_fine(client):
    row = _sent_row("wamid.C")

    response = _post(client, _statuses(
        {"id": "wamid.C", "status": "delivered", "timestamp": "1"},
        {"id": "wamid.C", "status": "read", "timestamp": "2"},
        _failed("wamid.unknown"),
    ))

    assert response.status_code == 200
    row.refresh_from_db()
    assert row.status == "sent" and row.bounce_reason is None


def test_other_objects_and_broken_documents_are_ignored(client):
    assert _post(client, {"object": "page", "entry": [{"changes": "nonsense"}]}).status_code == 200
    assert whatsapp_webhook.handle({"object": "whatsapp_business_account", "entry": [None, {"changes": [
        {"field": "messages", "value": {"statuses": ["x", {"status": "failed"}]}}]}]}) == {
        "statuses": 1, "failed": 0, "messages": 0}
    raw = b"{not json"
    response = client.generic("POST", URL, data=raw, content_type="application/json",
                              HTTP_X_HUB_SIGNATURE_256=_sign(raw))
    assert response.status_code == 400


def test_incoming_messages_are_counted_not_stored(client):
    payload = {"object": "whatsapp_business_account", "entry": [{"changes": [{"field": "messages", "value": {
        "contacts": [{"wa_id": "4915112345"}],
        "messages": [{"from": "4915112345", "id": "wamid.in", "type": "text", "text": {"body": "STOP"}}],
    }}]}]}

    assert whatsapp_webhook.handle(payload) == {"statuses": 0, "failed": 0, "messages": 1}
    assert not OutboundMessage.objects.using(f.DB).filter(message_id="wamid.in").exists()


def test_a_failed_alarm_message_reaches_its_case(client):
    location = f.make_location(f.make_account(), name="Halle Nord", project_id=4711)
    case = NotificationCase.objects.using(f.DB).create(
        kind="alarm", db=f.DB, location_id=location.pk, project_id=4711, stage=1,
        last_contact_at=timezone.now() - timedelta(minutes=1),
    )
    _sent_row("wamid.D", case_id=case.pk)

    _post(client, _statuses(_failed("wamid.D", code=131047, title="Re-engagement message")))

    case.refresh_from_db()
    bounce = case.events.get(kind="bounce")
    assert "131047" in bounce.data["reason"] and "only a template is delivered" in bounce.data["reason"]
    # It was the stage's only message: nobody was reached.
    assert case.unreachable_since is not None
    assert case.events.filter(kind="unreachable").exists()


def test_a_case_with_another_reached_recipient_stays_reachable(client):
    location = f.make_location(f.make_account(), name="Halle Nord", project_id=4711)
    case = NotificationCase.objects.using(f.DB).create(
        kind="alarm", db=f.DB, location_id=location.pk, project_id=4711, stage=1,
        last_contact_at=timezone.now() - timedelta(minutes=1),
    )
    _sent_row("wamid.E", case_id=case.pk)
    _sent_row("wamid.F", case_id=case.pk, recipient="+4916012345")

    _post(client, _statuses(_failed("wamid.E")))

    case.refresh_from_db()
    assert case.events.filter(kind="bounce").exists()
    assert case.unreachable_since is None


# -- Schnittstelle -----------------------------------------------------------

def test_the_interface_card_shows_the_webhook_setup(api_client, webhook_settings, monkeypatch):
    monkeypatch.setenv("FRONTEND_URL", "https://dashboard.progeo.com")
    user = f.make_user(perms=("module_interface_enabled",), email="rudi.radau@progeo.com")
    api_client.force_authenticate(user=user)
    assert api_client.get("/v1/interface/messenger/whatsapp/webhook/").status_code == 403

    user = f.make_user(perms=("module_interface_enabled", "module_interface_sms_enabled"),
                       email="kai.kunde@progeo.com")
    api_client.force_authenticate(user=user)
    webhook_settings.WHATSAPP_APP_SECRET = ""

    body = api_client.get("/v1/interface/messenger/whatsapp/webhook/").json()

    assert body["webhook"] == {"url": "https://dashboard.progeo.com/api/whatsapp/webhook/",
                               "verify_token_set": True, "app_secret_set": False, "last_event_at": None}
