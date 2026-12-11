"""The pseudo password of POST /v1/device/sample/query/.

Every legacy sender (legacyPro's script.php, the gprs_*.php scripts, the
filetype-1000 controllers) writes 4711 as the second value of the "Y" CSV -
over a million forwarded transmissions, not one other value. The route is
the app's most exposed one (its transfer token sits in the old PHP scripts),
so a request with any other value - or none - is not from one of them:

  - it is refused and nothing is stored,
  - every one is logged as an error (errors.jsonl -> Loki -> LogErrors alert),
  - the active superusers get a mail at once; further ones within
    NOTICE_COOLDOWN_SECONDS only in the log, so a flood of them cannot run
    into the outbound limits and trip the breaker (which stops all mails,
    alarms included).

The gprs_<project>.php route needs no check: there the backend builds the
"Y" strings itself (gprs_port.y_string), 4711 included.
"""
from django.contrib.auth.models import User
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.helper import outbound
from progeo.helper.basics import elog
from progeo.helper.safe_cache import cache_add

PSEUDO_PASSWORD = "4711"
TEMPLATE = "legacy_query_rejected"
CATEGORY = "security"
NOTICE_CACHE_KEY = "legacy_query_guard:notice"
NOTICE_COOLDOWN_SECONDS = 10 * 60
# The sender controls these values: only so much of them goes into log and mail.
MAX_SHOWN = 200


def pseudo_password(data):
    """The second value of a "Y" payload (string or list), stripped - "" without one."""
    if isinstance(data, (list, tuple)):
        values = list(data)
    elif isinstance(data, str):
        values = data.split(",")
    else:
        return ""
    return str(values[1]).strip() if len(values) > 1 else ""


def check(request, data) -> bool:
    """True if `data` carries the pseudo password; else log and notify, False."""
    received = pseudo_password(data)
    if received == PSEUDO_PASSWORD:
        return True
    context = _context(request, data, received)
    elog(f"legacy query refused - second value {context['received']!r} instead of the pseudo password, "
         f"from {context['ip']}, token {context['token']}", tag="[LEGACY_GUARD]")
    _notify(context)
    return False


def _shown(value):
    text = "" if value is None else str(value)
    return text if len(text) <= MAX_SHOWN else f"{text[:MAX_SHOWN]}… ({len(text)} characters)"


def _context(request, data, received):
    from progeo.helper.login_throttle import client_ip
    from progeo.helper.notification_cases import fmt

    token = getattr(request, "auth", None)
    payload = ",".join(map(str, data)) if isinstance(data, (list, tuple)) else data
    return {
        "received": _shown(received) or "(keiner)",
        "ip": client_ip(request) or "-",
        "user_agent": _shown(request.META.get("HTTP_USER_AGENT", "")) or "-",
        # The token's id and purpose - never the token itself.
        "token": f"{token.pk} ({token.purpose or '-'})" if token is not None else "-",
        "payload": _shown(payload) or "(leer)",
        "received_at": fmt(timezone.now()),
        "cooldown_minutes": NOTICE_COOLDOWN_SECONDS // 60,
    }


def superuser_emails():
    """Mail addresses of the active superusers, sorted, once each (not staff)."""
    users = User.objects.using(DEFAULT_DB_ALIAS).filter(is_superuser=True, is_active=True)
    return sorted({email.strip() for email in users.values_list("email", flat=True) if email and email.strip()})


def _notify(context):
    from progeo.tasks import send_template_mail_task

    # The claim: of many refused requests at once only one mails.
    if not cache_add(NOTICE_CACHE_KEY, 1, NOTICE_COOLDOWN_SECONDS):
        return
    try:
        recipients = superuser_emails()
        if not recipients:
            elog("legacy query refused, but no active superuser has a mail address", tag="[LEGACY_GUARD]")
            return
        # One mail each - outbound allows only a few recipients per mail.
        for email in recipients:
            outbound.dispatch(send_template_mail_task, [email], TEMPLATE, context, CATEGORY)
    except Exception as exc:  # noqa: BLE001 - the request is refused either way
        elog(f"legacy query refused, notice to the superusers failed: {exc!r}", tag="[LEGACY_GUARD]")
