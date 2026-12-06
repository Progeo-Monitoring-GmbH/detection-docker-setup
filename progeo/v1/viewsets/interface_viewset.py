"""Interface (Schnittstelle) configuration endpoints: SMTP server + Modbus + SMS
+ messengers (Signal / WhatsApp / Matrix).

The config is stored runtime-editable in SystemConfig (progeo/helper/
interface_config.py) and falls back to the django.env values until saved.

Permissions (all AND-combined, staff/superuser bypass):
  interface tab itself ..... module_interface_enabled
  SMTP  view  .............. + module_interface_smtp_enabled   (edit: smtp_edit)
  Modbus view .............. + module_interface_modbus_enabled (edit: modbus_edit)
  SMS   view  .............. + module_interface_sms_enabled    (edit: sms_edit)
  Messenger ................ like SMS - both are text message gateways
"""
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.viewsets import ViewSet
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import (
    has_module_permissions,
    permission_denied_response,
    require_module_permissions,
)
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.interface_config import (
    MESSENGER_CONFIGS,
    delete_owner_smtp_config,
    get_esendex_config,
    get_messenger_config,
    get_modbus_config,
    get_owner_smtp_config,
    get_smtp_config,
    set_esendex_config,
    set_messenger_config,
    set_modbus_config,
    set_owner_smtp_config,
    set_smtp_config,
)

PASSWORD_MASK = "********"


def _overrides(values, fields) -> dict:
    """The submitted (unsaved) form values among `fields`."""
    return {field: values[field] for field in fields if values.get(field) not in (None, "")}


def _changes(cfg, overrides, fields) -> bool:
    return any(field in overrides and str(overrides[field]) != str(cfg.get(field) or "") for field in fields)


def _target_override_denied(request, cfg, overrides, fields, edit_code):
    """A connection test against another host/port than the saved one needs
    the section's edit permission (whoever may save a host may test it) -
    else view-only users could make the server connect anywhere (internal
    network). Returns the 403 response, or None."""
    if _changes(cfg, overrides, fields) and not has_module_permissions(request.user, edit_code):
        return permission_denied_response([edit_code])
    return None

MODULE_INTERFACE = "module_interface_enabled"
MODULE_SMTP_ENABLED = "module_interface_smtp_enabled"
MODULE_SMTP_EDIT = "module_interface_smtp_edit"
MODULE_MODBUS_ENABLED = "module_interface_modbus_enabled"
MODULE_MODBUS_EDIT = "module_interface_modbus_edit"
MODULE_SMS_ENABLED = "module_interface_sms_enabled"
MODULE_SMS_EDIT = "module_interface_sms_edit"
MESSENGER_PATH = r"messenger/(?P<service>signal|whatsapp|matrix)"
SMTP_SERVER_PATH = r"smtp/servers/(?P<owner>[^/.]+)"


class InterfaceViewSet(ViewSet):
    """Runtime SMTP / Modbus / SMS configuration (see helper/interface_config.py)."""

    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    # ------------------------------------------------------------------ #
    # SMTP
    # ------------------------------------------------------------------ #

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path="smtp", methods=["GET", "POST"])
    def smtp(self, request, *args, **kwargs):
        """GET: current SMTP config (password masked). POST: save it."""
        if request.method == "GET":
            cfg = dict(get_smtp_config())
            if cfg.get("password"):
                cfg["password"] = PASSWORD_MASK
            return RequestSuccess({"config": cfg})

        if not has_module_permissions(request.user, MODULE_SMTP_EDIT):
            return permission_denied_response([MODULE_SMTP_EDIT])
        values = request.data if isinstance(request.data, dict) else {}
        saved = set_smtp_config(values)
        return RequestSuccess({
            "config": {
                **saved,
                "password": PASSWORD_MASK if saved.get("password") else "",
            }
        })

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path="smtp/test", methods=["POST"])
    def smtp_test(self, request, *args, **kwargs):
        """POST: test the SMTP connection (connect / TLS / login) with the
        effective config; submitted fields override it so unsaved form values
        can be tested too. Never sends mail."""
        from progeo.helper.emailhelper import test_smtp_connection

        cfg = dict(get_smtp_config())
        values = request.data if isinstance(request.data, dict) else {}
        overrides = _overrides(values, ("sender", "reply_to", "server", "port", "username"))
        denied = _target_override_denied(request, cfg, overrides, ("server", "port"), MODULE_SMTP_EDIT)
        if denied:
            return denied
        # An empty / masked password means "keep the stored one" - but only
        # for the stored server and login: never hand it to another host.
        password = values.get("password")
        if password not in (None, "", PASSWORD_MASK):
            cfg["password"] = password
        elif _changes(cfg, overrides, ("server", "username")):
            cfg["password"] = ""
        cfg.update(overrides)
        return RequestSuccess({"test": test_smtp_connection(cfg)})

    # ------------------------------------------------------------------ #
    # SMTP servers: the main config + the white-label owners' logins,
    # their reachability and which projects / users each one sends for
    # (helper/smtp_servers.py)
    # ------------------------------------------------------------------ #

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path="smtp/servers", methods=["GET"])
    def smtp_servers(self, request, *args, **kwargs):
        """GET: every SMTP server (passwords masked) and the routing."""
        from progeo.helper import smtp_servers

        return RequestSuccess({"servers": smtp_servers.servers(), "routing": smtp_servers.assignments()})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path="smtp/ping", methods=["GET"])
    def smtp_ping(self, request, *args, **kwargs):
        """GET: can each configured server be reached (TCP + SMTP greeting)?
        Only the stored hosts - never one from the request."""
        from progeo.helper import smtp_servers

        return RequestSuccess({"ping": smtp_servers.ping_servers()})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED, MODULE_SMTP_EDIT)
    @action(detail=False, url_path=SMTP_SERVER_PATH, methods=["POST"])
    def smtp_server(self, request, owner=None, *args, **kwargs):
        """POST: save owner `owner`'s server (new or changed; a masked password
        keeps the stored one while server and username stay)."""
        from progeo.helper import smtp_servers

        if not smtp_servers.valid_owner_key(owner):
            return RequestFailed({"reason": "invalid_key",
                                  "error": "Key: lower-case letters, digits, - and _ (max. 32)."})
        values = request.data if isinstance(request.data, dict) else {}
        saved = set_owner_smtp_config(owner, values)
        return RequestSuccess({"config": {**saved, "password": PASSWORD_MASK if saved.get("password") else ""}})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED, MODULE_SMTP_EDIT)
    @action(detail=False, url_path=SMTP_SERVER_PATH + "/delete", methods=["POST"])
    def smtp_server_delete(self, request, owner=None, *args, **kwargs):
        """POST: remove owner `owner`'s server and its assignments."""
        if not delete_owner_smtp_config(owner):
            return RequestFailed({"reason": "not_found"}, status=404)
        return RequestSuccess({"deleted": owner})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path=SMTP_SERVER_PATH + "/test", methods=["POST"])
    def smtp_server_test(self, request, owner=None, *args, **kwargs):
        """POST: connect / TLS / login with owner `owner`'s server - as
        smtp_test: unsaved form values override it, the stored password only
        for the stored server and login. Never sends mail."""
        from progeo.helper.emailhelper import test_smtp_connection

        cfg = get_owner_smtp_config(owner)
        if cfg is None:
            return RequestFailed({"reason": "not_found"}, status=404)
        values = request.data if isinstance(request.data, dict) else {}
        overrides = _overrides(values, ("sender", "reply_to", "server", "port", "username"))
        denied = _target_override_denied(request, cfg, overrides, ("server", "port"), MODULE_SMTP_EDIT)
        if denied:
            return denied
        password = values.get("password")
        if password not in (None, "", PASSWORD_MASK):
            cfg["password"] = password
        elif _changes(cfg, overrides, ("server", "username")):
            cfg["password"] = ""
        cfg.update(overrides)
        return RequestSuccess({"test": test_smtp_connection(cfg)})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMTP_ENABLED)
    @action(detail=False, url_path="smtp/routing", methods=["GET", "POST"])
    def smtp_routing(self, request, *args, **kwargs):
        """GET: the routing. POST (smtp_edit): change it -
        {"default"?: key, "projects"?: {project number: key | ""},
         "users"?: {email or user id: key | ""}} - "" removes an assignment.
        A project needs a location with that number, a user must exist."""
        from django.contrib.auth.models import User

        from progeo.helper import smtp_servers
        from progeo.v1.models import ProgeoLocation

        if request.method == "POST":
            if not has_module_permissions(request.user, MODULE_SMTP_EDIT):
                return permission_denied_response([MODULE_SMTP_EDIT])
            values = request.data if isinstance(request.data, dict) else {}
            projects, users, unknown = {}, {}, []
            for number, owner in (values.get("projects") or {}).items():
                number = str(number).strip()
                if not number.isdigit() or not ProgeoLocation.objects.filter(project_id=int(number)).exists():
                    unknown.append(f"project {number}")
                    continue
                projects[number] = owner or ""
            for who, owner in (values.get("users") or {}).items():
                who = str(who).strip()
                user = (User.objects.filter(pk=int(who)).first() if who.isdigit()
                        else User.objects.filter(email__iexact=who).order_by("pk").first())
                if user is None:
                    unknown.append(f"user {who}")
                    continue
                users[str(user.pk)] = owner or ""
            if unknown:
                return RequestFailed({"reason": "unknown", "error": f"Not found: {', '.join(unknown)}"})
            try:
                smtp_servers.set_routing(default=values.get("default"), projects=projects or None,
                                         users=users or None)
            except smtp_servers.RoutingError as exc:
                return RequestFailed({"reason": "unknown_server", "error": str(exc)})
        return RequestSuccess({"routing": smtp_servers.assignments()})

    # ------------------------------------------------------------------ #
    # Modbus
    # ------------------------------------------------------------------ #

    @require_module_permissions(MODULE_INTERFACE, MODULE_MODBUS_ENABLED)
    @action(detail=False, url_path="modbus", methods=["GET", "POST"])
    def modbus(self, request, *args, **kwargs):
        """GET: current Modbus config. POST: save it."""
        if request.method == "GET":
            return RequestSuccess({"config": get_modbus_config()})

        if not has_module_permissions(request.user, MODULE_MODBUS_EDIT):
            return permission_denied_response([MODULE_MODBUS_EDIT])
        values = request.data if isinstance(request.data, dict) else {}
        return RequestSuccess({"config": set_modbus_config(values)})

    @require_module_permissions(MODULE_INTERFACE, MODULE_MODBUS_ENABLED)
    @action(detail=False, url_path="modbus/test", methods=["POST"])
    def modbus_test(self, request, *args, **kwargs):
        """POST: test the Modbus TCP connection (connect + read the start
        register) with the effective config; submitted fields override it so
        unsaved form values can be tested too. Never writes registers."""
        from progeo.helper.modbus_tcp import test_modbus_connection

        cfg = dict(get_modbus_config())
        values = request.data if isinstance(request.data, dict) else {}
        overrides = _overrides(values, ("host", "port", "unit_id", "timeout", "start_address"))
        denied = _target_override_denied(request, cfg, overrides, ("host", "port"), MODULE_MODBUS_EDIT)
        if denied:
            return denied
        cfg.update(overrides)
        return RequestSuccess({"test": test_modbus_connection(cfg)})

    # ------------------------------------------------------------------ #
    # SMS (Esendex)
    # ------------------------------------------------------------------ #

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED)
    @action(detail=False, url_path="sms", methods=["GET", "POST"])
    def get_sms_config(self, request, *args, **kwargs):
        """GET: current Esendex SMS config (password masked). POST: save it."""
        if request.method == "GET":
            cfg = dict(get_esendex_config())
            if cfg.get("password"):
                cfg["password"] = PASSWORD_MASK
            return RequestSuccess({"config": cfg})

        if not has_module_permissions(request.user, MODULE_SMS_EDIT):
            return permission_denied_response([MODULE_SMS_EDIT])
        values = request.data if isinstance(request.data, dict) else {}
        saved = set_esendex_config(values)
        return RequestSuccess({
            "config": {
                **saved,
                "password": PASSWORD_MASK if saved.get("password") else "",
            }
        })

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED, MODULE_SMS_EDIT)
    @action(detail=False, url_path="sms/test", methods=["POST"])
    def sms_test(self, request, *args, **kwargs):
        """POST: send a real test SMS via Esendex.

        Body: {"to": "+4915...", "message"?: "..."} plus optional config
        overrides (account_reference/username/password/from) so unsaved form
        values can be validated before saving. Costs one SMS.
        """
        from progeo.helper.esendex import DEFAULT_TEST_BODY, EsendexError, send_sms

        values = request.data if isinstance(request.data, dict) else {}
        to = str(values.get("to") or "").strip()
        if not to:
            return RequestSuccess({
                "test": {
                    "ok": False,
                    "steps": [],
                    "error": "No recipient phone number given ('to' is empty).",
                }
            })

        cfg = dict(get_esendex_config())
        for field in ("account_reference", "username", "from"):
            if values.get(field) not in (None, ""):
                cfg[field] = values[field]
        password = values.get("password")
        if password not in (None, "", PASSWORD_MASK):
            cfg["password"] = password

        body = str(values.get("message") or DEFAULT_TEST_BODY).strip()
        sender = str(values.get("from") or "").strip() or None
        steps = [f"Sending SMS to {to} via Esendex ..."]
        try:
            result = send_sms(to, body, cfg=cfg, sender=sender, category="test")
            if result.get("dry_run"):
                steps.append("SMS_DRY_RUN is on: logged only, nothing was sent to Esendex.")
                return RequestSuccess({"test": {"ok": True, "steps": steps, "error": None, "dry_run": True}})
            steps.append(
                "Delivered"
                + (f" (batch {result.get('batch_id')})" if result.get("batch_id") else "")
                + "."
            )
            return RequestSuccess({"test": {"ok": True, "steps": steps, "error": None}})
        except EsendexError as exc:
            steps.append("Sending failed.")
            return RequestSuccess({
                "test": {"ok": False, "steps": steps, "error": str(exc)}
            })

    # ------------------------------------------------------------------ #
    # Messenger (Signal / WhatsApp / Matrix)
    # ------------------------------------------------------------------ #

    @staticmethod
    def _masked_messenger(service, cfg):
        cfg = dict(cfg)
        secret = MESSENGER_CONFIGS[service][3]
        if secret and cfg.get(secret):
            cfg[secret] = PASSWORD_MASK
        return cfg

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED)
    @action(detail=False, url_path=MESSENGER_PATH, methods=["GET", "POST"])
    def messenger(self, request, service=None, *args, **kwargs):
        """GET: the gateway config of `service` (token masked) and whether it
        is complete. POST: save it."""
        from progeo.helper.messenger import is_configured

        if request.method == "POST":
            if not has_module_permissions(request.user, MODULE_SMS_EDIT):
                return permission_denied_response([MODULE_SMS_EDIT])
            set_messenger_config(service, request.data if isinstance(request.data, dict) else {})
        return RequestSuccess({
            "config": self._masked_messenger(service, get_messenger_config(service)),
            "configured": is_configured(service),
        })

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED)
    @action(detail=False, url_path="messenger/whatsapp/webhook", methods=["GET"])
    def whatsapp_webhook(self, request, *args, **kwargs):
        """GET: the WhatsApp webhook as Meta must be set up - the callback URL,
        whether its env secrets are set, the last event received."""
        from progeo.helper import whatsapp_webhook

        return RequestSuccess({"webhook": whatsapp_webhook.status()})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED, MODULE_SMS_EDIT)
    @action(detail=False, url_path=MESSENGER_PATH + "/test", methods=["POST"])
    def messenger_test(self, request, service=None, *args, **kwargs):
        """POST: send a real test message via `service`.

        Body: {"to": "+4915..." | "@name:server", "message"?: "...",
        "language"?: "de"|"en"|"nl" (the WhatsApp template's)} plus optional
        config overrides, so unsaved form values can be tested."""
        from progeo.helper.messenger import (
            DEFAULT_TEST_BODY,
            LABELS,
            MessengerError,
            send_message,
        )

        values = request.data if isinstance(request.data, dict) else {}
        to = str(values.get("to") or "").strip()
        if not to:
            return RequestSuccess({
                "test": {"ok": False, "steps": [], "error": "No recipient given ('to' is empty)."}
            })
        cfg = get_messenger_config(service)
        overrides = {
            field: value for field, value in values.items()
            if field in cfg and value not in (None, "", PASSWORD_MASK)
        }
        # The stored token never follows a test to another account/server.
        _key, _default, _env, secret, bound = MESSENGER_CONFIGS[service]
        if secret and secret not in overrides and _changes(cfg, overrides, bound):
            return RequestSuccess({"test": {
                "ok": False, "steps": [],
                "error": f"Enter the {secret.replace('_', ' ')} again - {', '.join(bound)} changed.",
            }})

        body = str(values.get("message") or DEFAULT_TEST_BODY).strip()
        language = str(values.get("language") or "").strip() or None
        steps = [f"Sending a {LABELS[service]} message to {to} ..."]
        try:
            result = send_message(service, to, body, cfg=overrides, category="test", language=language)
        except MessengerError as exc:
            steps.append("Sending failed.")
            return RequestSuccess({"test": {"ok": False, "steps": steps, "error": str(exc)}})
        if result.get("dry_run"):
            steps.append(f"MESSENGER_DRY_RUN is on: logged only, nothing was sent to {LABELS[service]}.")
            return RequestSuccess({"test": {"ok": True, "steps": steps, "error": None, "dry_run": True}})
        steps.append("Delivered" + (f" ({result['message_id']})" if result.get("message_id") else "") + ".")
        return RequestSuccess({"test": {"ok": True, "steps": steps, "error": None}})

    # ------------------------------------------------------------------ #
    # Signal: linking ProGeo's Signal number to the bridge
    # ------------------------------------------------------------------ #

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED)
    @action(detail=False, url_path="messenger/signal/status", methods=["GET"])
    def signal_link_status(self, request, *args, **kwargs):
        """GET: the Signal number(s) the bridge is linked to, for the bot."""
        from progeo.helper.messenger import MessengerError, signal_status

        try:
            return RequestSuccess({"status": signal_status()})
        except MessengerError as exc:
            return RequestSuccess({"status": None, "error": str(exc)})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED, MODULE_SMS_EDIT)
    @action(detail=False, url_path="messenger/signal/link", methods=["POST"])
    def signal_link(self, request, *args, **kwargs):
        """POST: start linking - returns the QR code to scan in the Signal app
        of ProGeo's phone (Settings -> Linked devices). A background task
        waits for the scan; GET .../link/<login_id>/ tells how it went."""
        from progeo.helper import outbound
        from progeo.helper.matrix_accounts import qr_data_uri
        from progeo.helper.messenger import MessengerError, signal_link_start
        from progeo.tasks import signal_link_wait_task

        try:
            login = signal_link_start()
        except MessengerError as exc:
            return RequestSuccess({"link": None, "error": str(exc)})
        outbound.dispatch(signal_link_wait_task, login["login_id"], login["step_id"])
        return RequestSuccess({"link": {"login_id": login["login_id"], "qr": qr_data_uri(login["qr_data"]),
                                        "instructions": login["instructions"]}})

    @require_module_permissions(MODULE_INTERFACE, MODULE_SMS_ENABLED, MODULE_SMS_EDIT)
    @action(detail=False, url_path=r"messenger/signal/link/(?P<login_id>[A-Za-z0-9_-]{1,64})", methods=["GET"])
    def signal_link_state(self, request, login_id=None, *args, **kwargs):
        """GET: {"state": "waiting" | "linked" | "failed", "error"?}."""
        from django.core.cache import cache

        from progeo.tasks import SIGNAL_LINK_CACHE

        return RequestSuccess({"link": cache.get(f"{SIGNAL_LINK_CACHE}{login_id}") or {"state": "waiting"}})
