"""Messenger notifications: Signal, WhatsApp and Matrix.

A user picks one messenger in the profile (UserProfile.messenger, address:
UserProfile.messenger_address()); ProgeoAccess rules with the MESSENGER
transport bit then reach them there. The gateways are configured in the
"Schnittstelle" tab (SystemConfig rows "signal" / "whatsapp" / "matrix", see
helper/interface_config.py), with django.env as fallback:

  Signal    through Matrix: mautrix-signal (container progeo-signal-bridge,
            profile "messenger") is linked to ProGeo's Signal number as the
            Matrix bot's login (signal_link_start - a QR code staff scan in
            the Signal app). Per recipient the bridge opens a chat
              POST {bridge_url}/_matrix/provision/v3/create_dm/{phone}
            and the bot posts the message there - like any Matrix message.
            "Sent" means handed to the bridge; Signal errors show up later as
            bridge notices in that chat.
  WhatsApp  WhatsApp Business Cloud API (Meta):
              POST https://graph.facebook.com/{api_version}/{phone_number_id}/messages
            Business-initiated messages are only delivered as approved
            templates (outside the 24h window after the user wrote to us).
            With `template` set the text goes in as two body parameters
            (template_parameters: {{1}} the first line, {{2}} the rest), in
            the recipient's language when the template is approved in it
            (template_language_for: `template_languages`, else the fallback
            `template_language`). Delivery reports come back through the
            webhook (helper/whatsapp_webhook.py): a failed message counts as
            bounced, like a mail.
  Matrix    a bot account on the homeserver (access token) - our own is
            progeo-matrix (profile "messenger", docker/matrix/README.md),
            whose users sign in with their portal login (helper/matrix_accounts.py). A user address
            "@name:server" gets a direct room, created on first use and
            remembered in SystemConfig "matrix_rooms"; "!room:server" is used
            as is. Messages are not end-to-end encrypted.

Every send goes through the outbound guard (helper/outbound.py: limits,
circuit breaker, MESSENGER_DRY_RUN) and is logged as an OutboundMessage
(channel "messenger", the service as "[Label] " prefix of the subject - the
location's Benachrichtigungen timeline reads it from there).
"""
import uuid
from urllib.parse import quote

import requests

from progeo.helper import outbound
from progeo.helper.basics import elog, ilog
from progeo.helper.interface_config import get_messenger_config

SERVICES = ("signal", "whatsapp", "matrix")
LABELS = {"signal": "Signal", "whatsapp": "WhatsApp", "matrix": "Matrix"}
# Required config fields per service (the rest has defaults).
REQUIRED = {
    "signal": ("bridge_url", "provisioning_secret"),
    "whatsapp": ("phone_number_id", "access_token"),
    "matrix": ("homeserver", "access_token"),
}
MATRIX_ROOMS_KEY = "matrix_rooms"
MAX_LENGTH = 2000
# Meta allows 1024 characters for a template body including its own text:
# the two parameters stay well below that together.
TEMPLATE_HEADLINE_MAX = 200
TEMPLATE_DETAILS_MAX = 700
TIMEOUT = 15
# How long a Signal QR code waits to be scanned (signal_link_wait).
SIGNAL_LINK_TIMEOUT = 300

DEFAULT_TEST_BODY = "ProGeo: Messenger-Verbindung funktioniert."


class MessengerError(Exception):
    """Raised when a messenger request cannot be made or is rejected."""


class MessengerBlocked(MessengerError):
    """Not handed to the gateway: rate limit or circuit breaker (helper/outbound.py)."""


def effective_config(service: str, cfg: dict | None = None) -> dict:
    """Stored/env config of `service` merged with non-empty overrides."""
    merged = dict(get_messenger_config(service))
    for field, value in (cfg or {}).items():
        if field in merged and value not in (None, ""):
            merged[field] = str(value).strip()
    return merged


def is_configured(service: str, cfg: dict | None = None) -> bool:
    cfg = effective_config(service, cfg)
    complete = all(str(cfg.get(field) or "").strip() for field in REQUIRED[service])
    # Signal messages are sent by the Matrix bot.
    return complete and (service != "signal" or is_configured("matrix"))


def configured_services() -> list[str]:
    """The services users can pick - those with a complete gateway config."""
    return [service for service in SERVICES if is_configured(service)]


def normalize_recipient(service: str, address) -> str:
    """Phone numbers in international format for Signal/WhatsApp, the Matrix
    ID / room ID as given."""
    if service == "matrix":
        return str(address or "").strip()
    return outbound.normalize_phone(address) or str(address or "").strip()


def messenger_service(subject: str) -> str | None:
    """The service of a logged messenger message, from the "[Label] " prefix
    send_message puts in front of its OutboundMessage subject."""
    for service, label in LABELS.items():
        if str(subject or "").startswith(f"[{label}]"):
            return service
    return None


def message_text(body: str) -> str:
    text = str(body or "").strip()
    return text if len(text) <= MAX_LENGTH else text[:MAX_LENGTH - 3].rstrip() + "..."


def send_message(service: str, to: str, body: str, cfg: dict | None = None, location=None,
                 category: str = "system", bypass_location_switch: bool = False,
                 language: str | None = None, case_id: int | None = None) -> dict:
    """Send one messenger message and log the attempt.

    The outbound guard runs first: a `location` whose notifications are
    disabled holds the message back ("withheld": True, nothing raised -
    `bypass_location_switch` skips that check); limits / the circuit breaker raise
    MessengerBlocked, and with settings.MESSENGER_DRY_RUN the message is only
    logged. `cfg` overrides the stored gateway config (unsaved form values).
    `language` (de/en/nl): the recipient's, for the WhatsApp template.
    `case_id`: the NotificationCase the message belongs to - a failed
    WhatsApp delivery (webhook) reaches the case like a mail bounce.

    Returns {"success": True, "service", "to", "message_id"} - plus
    "dry_run": True when nothing was sent.

    Raises:
        MessengerError: unknown service, missing config, network failure or
            an API error response (included, so the UI can show it).
        MessengerBlocked: a limit or the circuit breaker stopped the message.
    """
    from progeo.v1.models import OutboundMessage

    if service not in SERVICES:
        raise MessengerError(f"Unknown messenger '{service}'.")
    status = OutboundMessage.Status
    channel = OutboundMessage.Channel.MESSENGER
    body = message_text(body)
    recipient = normalize_recipient(service, to)
    if not recipient:
        raise MessengerError(f"No {LABELS[service]} address given.")
    effective = effective_config(service, cfg)
    subject = f"[{LABELS[service]}] {body}"

    if not bypass_location_switch and outbound.notifications_withheld(location):
        ilog(f"{LABELS[service]} message to {recipient} withheld: notifications of location {location.pk} disabled",
             tag="[MESSENGER]")
        outbound.log(channel, status.WITHHELD, recipient, category=category, subject=subject,
                     location=location, error=outbound.WITHHELD_ERROR, case_id=case_id)
        return {"success": False, "withheld": True, "service": service, "to": recipient, "message_id": None}

    _allowed, rejected = outbound.check(channel, [recipient])
    if recipient in rejected:
        reject_status, error = rejected[recipient]
        elog(f"{LABELS[service]} message to {recipient} not sent: {error}", tag="[MESSENGER]")
        outbound.log(channel, reject_status, recipient, category=category, subject=subject,
                     location=location, error=error, case_id=case_id)
        raise MessengerBlocked(error)

    if outbound.messenger_dry_run():
        ilog(f"MESSENGER_DRY_RUN: {LABELS[service]} message to {recipient} logged, not sent", tag="[MESSENGER]")
        outbound.log(channel, status.DRY_RUN, recipient, category=category, subject=subject, location=location,
                     case_id=case_id)
        return {"success": True, "dry_run": True, "service": service, "to": recipient, "message_id": None}

    try:
        message_id = _dispatch(service, recipient, body, effective, language=language)
    except MessengerError as exc:
        elog(f"{LABELS[service]} message to {recipient} failed: {exc}", tag="[MESSENGER]")
        outbound.log(channel, status.FAILED, recipient, actual_recipient=recipient, category=category,
                     subject=subject, location=location, error=str(exc), case_id=case_id)
        raise
    ilog(f"{LABELS[service]} message sent to {recipient} ({message_id})", tag="[MESSENGER]")
    outbound.log(channel, status.SENT, recipient, actual_recipient=recipient, category=category,
                 subject=subject, message_id=message_id or "", location=location, case_id=case_id)
    return {"success": True, "service": service, "to": recipient, "message_id": message_id}


def _dispatch(service: str, to: str, body: str, cfg: dict, language: str | None = None) -> str | None:
    """The actual gateway request of send_message, without logging. Returns
    the gateway's message id (if it has one)."""
    missing = [field for field in REQUIRED[service] if not str(cfg.get(field) or "").strip()]
    if missing:
        raise MessengerError(f"{LABELS[service]} is not configured: missing {', '.join(missing)}.")
    if service == "whatsapp":
        return _send_whatsapp(to, body, cfg, language=language)
    return {"signal": _send_signal, "matrix": _send_matrix}[service](to, body, cfg)


def _request(service: str, method: str, url: str, timeout: int = TIMEOUT, **kwargs):
    """`requests.request` -> (response, parsed json or None); network errors
    become MessengerError."""
    try:
        response = requests.request(method, url, timeout=timeout, **kwargs)
    except requests.RequestException as exc:
        raise MessengerError(f"Could not reach the {LABELS[service]} API: {type(exc).__name__}: {exc}") from exc
    try:
        data = response.json() if response.text else None
    except ValueError:
        data = None
    return response, data


def _api_error(service: str, response) -> MessengerError:
    snippet = (response.text or "").strip().replace("\n", " ")[:400]
    return MessengerError(
        f"{LABELS[service]} API answered HTTP {response.status_code}" + (f": {snippet}" if snippet else ".")
    )


# ---------------------------------------------------------------------------- Signal (via Matrix)

def _matrix_bot():
    """(config, user id) of the Matrix bot - it is the bridge's Signal login."""
    cfg = effective_config("matrix")
    if not is_configured("matrix"):
        raise MessengerError("Signal is sent by the Matrix bot: configure Matrix first.")
    response, data = _request("matrix", "GET", _matrix_url(cfg, "/account/whoami"), headers=_matrix_headers(cfg))
    user_id = data.get("user_id") if isinstance(data, dict) else None
    if not response.ok or not user_id:
        raise _api_error("matrix", response)
    return cfg, user_id


def _provision(cfg: dict, method: str, path: str, bot_id: str, **kwargs):
    """A request to the bridge's provisioning API, on behalf of the bot."""
    separator = "&" if "?" in path else "?"
    url = f"{str(cfg['bridge_url']).rstrip('/')}/_matrix/provision/v3{path}{separator}user_id={quote(bot_id)}"
    return _request("signal", method, url, headers={"Authorization": f"Bearer {cfg['provisioning_secret']}"},
                    **kwargs)


def _signal_room(to: str, cfg: dict, matrix_cfg: dict, bot_id: str, fresh: bool = False) -> str:
    """The bridged chat with phone number `to` (remembered in matrix_rooms)."""
    key = f"signal:{to}"
    room_id = None if fresh else _matrix_rooms().get(key)
    if room_id:
        return room_id
    response, data = _provision(cfg, "POST", f"/create_dm/{quote(to, safe='')}", bot_id)
    room_id = data.get("dm_room_mxid") if isinstance(data, dict) else None
    if not response.ok or not room_id:
        raise _api_error("signal", response)
    # The bridge invites the bot into the new chat.
    response, _data = _request("matrix", "POST", _matrix_url(matrix_cfg, f"/join/{quote(room_id, safe='')}"),
                               headers=_matrix_headers(matrix_cfg), json={})
    if not response.ok:
        raise _api_error("matrix", response)
    _remember_matrix_room(key, room_id)
    return room_id


def _send_signal(to: str, body: str, cfg: dict) -> str | None:
    matrix_cfg, bot_id = _matrix_bot()
    response, data = _post_matrix_message(_signal_room(to, cfg, matrix_cfg, bot_id), body, matrix_cfg)
    if response.status_code in (403, 404):
        # The remembered chat is gone: the bridge opens a new one.
        _remember_matrix_room(f"signal:{to}", None)
        response, data = _post_matrix_message(_signal_room(to, cfg, matrix_cfg, bot_id, fresh=True), body, matrix_cfg)
    if not response.ok:
        raise _api_error("matrix", response)
    return data.get("event_id") if isinstance(data, dict) else None


def signal_status(cfg: dict | None = None) -> dict:
    """The bridge's Signal logins of the bot: [{"id", "name", "state"}]."""
    cfg = effective_config("signal", cfg)
    _matrix_cfg, bot_id = _matrix_bot()
    response, data = _provision(cfg, "GET", "/whoami", bot_id)
    if not response.ok or not isinstance(data, dict):
        raise _api_error("signal", response)
    logins = []
    for login in data.get("logins") or []:
        profile = login.get("profile") or {}
        logins.append({
            "id": login.get("id"),
            "name": login.get("name") or profile.get("phone") or profile.get("name"),
            "state": (login.get("state") or {}).get("state_event"),
        })
    return {"bot": bot_id, "logins": logins}


def signal_link_start(cfg: dict | None = None) -> dict:
    """Start linking ProGeo's Signal number to the bridge: {"login_id",
    "step_id", "qr_data", "instructions"} - the QR code is scanned in the
    Signal app (Settings -> Linked devices), signal_link_wait finishes it."""
    cfg = effective_config("signal", cfg)
    _matrix_cfg, bot_id = _matrix_bot()
    response, data = _provision(cfg, "GET", "/login/flows", bot_id)
    flows = [flow.get("id") for flow in (data or {}).get("flows") or [] if isinstance(flow, dict)]
    if not response.ok or not flows:
        raise _api_error("signal", response)
    flow = "qr" if "qr" in flows else flows[0]
    response, data = _provision(cfg, "POST", f"/login/start/{quote(flow, safe='')}", bot_id, json={})
    display = (data or {}).get("display_and_wait") or {}
    if not response.ok or display.get("type") != "qr" or not data.get("login_id"):
        raise _api_error("signal", response)
    return {"login_id": data["login_id"], "step_id": data.get("step_id"), "qr_data": display.get("data"),
            "instructions": data.get("instructions")}


def signal_link_wait(login_id: str, step_id: str, cfg: dict | None = None) -> dict:
    """Wait (up to SIGNAL_LINK_TIMEOUT) until the QR code was scanned. Returns
    {"linked": True, "login": <id>} or raises MessengerError."""
    cfg = effective_config("signal", cfg)
    _matrix_cfg, bot_id = _matrix_bot()
    response, data = _provision(
        cfg, "POST", f"/login/step/{quote(login_id, safe='')}/{quote(step_id, safe='')}/display_and_wait",
        bot_id, json={}, timeout=SIGNAL_LINK_TIMEOUT,
    )
    if not response.ok or not isinstance(data, dict):
        raise _api_error("signal", response)
    if data.get("type") != "complete":
        raise MessengerError(f"Signal login not finished: {data.get('instructions') or data.get('type')}")
    return {"linked": True, "login": (data.get("complete") or {}).get("user_login_id")}


# ---------------------------------------------------------------------------- WhatsApp

def whatsapp_parameter(text: str) -> str:
    """Template parameters must not contain newlines, tabs or more than four
    spaces in a row."""
    return " ".join(str(text).split())


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit - 3].rstrip() + "..."


def template_parameters(body: str) -> list[str]:
    """The two body parameters of the WhatsApp template: {{1}} the first line
    of the text (the headline), {{2}} the other lines joined with " · ".
    Meta refuses empty parameters: a missing part is "-"."""
    lines = [line for line in (whatsapp_parameter(line) for line in str(body or "").splitlines()) if line]
    headline = _cut(lines[0], TEMPLATE_HEADLINE_MAX) if lines else "-"
    details = _cut(" · ".join(lines[1:]), TEMPLATE_DETAILS_MAX) if len(lines) > 1 else "-"
    return [headline, details]


def template_language_for(cfg: dict, language: str | None) -> str:
    """The template language to send in for a recipient `language`
    (de/en/nl): the entry of `template_languages` - the comma separated
    Meta codes the template is approved in, e.g. "de,en_GB,nl" - that is
    the language or a variant of it; otherwise the fallback `template_language`."""
    fallback = str(cfg.get("template_language") or "de").strip()
    wanted = str(language or "").strip().lower().replace("-", "_")
    if not wanted:
        return fallback
    approved = [code.strip() for code in str(cfg.get("template_languages") or "").split(",") if code.strip()]
    for code in approved:
        if code.lower() == wanted:
            return code
    for code in approved:
        if code.lower().split("_")[0] == wanted.split("_")[0]:
            return code
    return fallback


def _send_whatsapp(to: str, body: str, cfg: dict, language: str | None = None) -> str | None:
    url = (f"https://graph.facebook.com/{cfg.get('api_version') or 'v21.0'}/"
           f"{quote(str(cfg['phone_number_id']), safe='')}/messages")
    payload = {"messaging_product": "whatsapp", "to": to.lstrip("+")}
    if cfg.get("template"):
        payload.update({"type": "template", "template": {
            "name": cfg["template"],
            "language": {"code": template_language_for(cfg, language)},
            "components": [{"type": "body", "parameters": [
                {"type": "text", "text": text} for text in template_parameters(body)
            ]}],
        }})
    else:
        payload.update({"type": "text", "text": {"body": body}})
    response, data = _request(
        "whatsapp", "POST", url, json=payload, headers={"Authorization": f"Bearer {cfg['access_token']}"},
    )
    if not response.ok:
        raise _api_error("whatsapp", response)
    messages = data.get("messages") if isinstance(data, dict) else None
    return messages[0].get("id") if messages and isinstance(messages[0], dict) else None


# ---------------------------------------------------------------------------- Matrix

def _matrix_url(cfg: dict, path: str) -> str:
    return f"{str(cfg['homeserver']).rstrip('/')}/_matrix/client/v3{path}"


def _matrix_headers(cfg: dict) -> dict:
    return {"Authorization": f"Bearer {cfg['access_token']}"}


def _matrix_rooms() -> dict:
    from progeo.v1.models import SystemConfig

    row = SystemConfig.objects.using("default").filter(key=MATRIX_ROOMS_KEY).first()
    return dict(row.value) if row and isinstance(row.value, dict) else {}


def _remember_matrix_room(key: str, room_id: str | None) -> None:
    """`key`: a Matrix user ID, or "signal:<phone>" for a bridged chat."""
    from progeo.v1.models import SystemConfig

    rooms = _matrix_rooms()
    if room_id:
        rooms[key] = room_id
    else:
        rooms.pop(key, None)
    SystemConfig.objects.using("default").update_or_create(key=MATRIX_ROOMS_KEY, defaults={"value": rooms})


def _create_matrix_room(user_id: str, cfg: dict) -> str:
    response, data = _request(
        "matrix", "POST", _matrix_url(cfg, "/createRoom"), headers=_matrix_headers(cfg),
        json={"invite": [user_id], "is_direct": True, "preset": "trusted_private_chat", "name": "ProGeo"},
    )
    room_id = data.get("room_id") if isinstance(data, dict) else None
    if not response.ok or not room_id:
        raise _api_error("matrix", response)
    _remember_matrix_room(user_id, room_id)
    return room_id


def _post_matrix_message(room_id: str, body: str, cfg: dict):
    path = f"/rooms/{quote(room_id, safe='')}/send/m.room.message/{uuid.uuid4().hex}"
    return _request("matrix", "PUT", _matrix_url(cfg, path), headers=_matrix_headers(cfg),
                    json={"msgtype": "m.text", "body": body})


def _send_matrix(to: str, body: str, cfg: dict) -> str | None:
    if to.startswith("!"):
        room_id, user_id = to, None
    elif to.startswith("@") and ":" in to:
        user_id = to
        room_id = _matrix_rooms().get(user_id) or _create_matrix_room(user_id, cfg)
    else:
        raise MessengerError(f"'{to}' is no Matrix ID (@name:server) or room ID (!room:server).")
    response, data = _post_matrix_message(room_id, body, cfg)
    if response.status_code in (403, 404) and user_id:
        # The remembered room is gone or the bot left it: a new direct room.
        _remember_matrix_room(user_id, None)
        response, data = _post_matrix_message(_create_matrix_room(user_id, cfg), body, cfg)
    if not response.ok:
        raise _api_error("matrix", response)
    return data.get("event_id") if isinstance(data, dict) else None
