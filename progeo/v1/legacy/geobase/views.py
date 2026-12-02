"""The device endpoints of the old GeobaseWEB folders (www.progeo.com
/GeobaseWEB/<site>/...), answered by Django instead of PHP:

    POST <site>/catch.php                      upload (field "file")
    GET  Afvalzorg/files/live_<st>.php?E0=...  hourly status of a geologger
    GET  Afvalzorg/files/ack_<st>.php          automatic measurement starts -> mail
    GET  Afvalzorg/files/exec_<st>.php         mail the new database to the customer
    GET  Afvalzorg/config<...>.txt|.bat        measuring plan / command file
    GET  <site>/wdog.php                       watchdog ping
    POST stabi/reply.php  Meldung=...          message -> mail

No authentication: the Basic Auth of Afvalzorg's .htaccess guarded the old
customer pages; the devices sent its credentials, nginx (docker/nginx/
snippets/geobase.conf) now passes them through unchecked - krefeld and
stabi never had any.

The answers are the PHP's, byte for byte where a device might read them
(test_geobase_endpoints.py replays geobase_oracle.json, recorded from the
original scripts). Deliberate differences - bugs of the scripts:
- every request is logged as a GeobaseEvent (no logcatch.txt/loglive_*.txt);
- krefeld no longer forwards uploads to status.progeo.com (it has failed for
  years: the logs show "><" / 503 answers);
- exec_<st>.php without lname_<st>.txt sends no mail (PHP sent one with an
  empty subject and no attachment);
- two DATA.TXT of the same second no longer overwrite each other;
- only the uploads the portal uses are stored (sites.Site.keep) - the SVG
  plans and HTML reports for the old customer pages are answered as
  before, but dropped;
- the client IP is logged (wdog.php's $REMOTE_ADDR was always empty).
"""

import base64
import binascii
import ipaddress
import re
import secrets
import string
from datetime import datetime

from django.conf import settings
from django.db import transaction
from django.http import HttpResponse, HttpResponseNotFound
from django.utils.html import escape
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods

from progeo.helper.basics import elog, ilog, wlog
from progeo.v1.legacy.geobase import mails, storage
from progeo.v1.legacy.geobase.sites import C2_DOWNLOADS, CONFIG_FILE_PATTERN, SITES
from progeo.v1.legacy.gprs_port import php_float
from progeo.v1.models import GeobaseEvent

TAG = "[GEOBASE]"
_CONFIG_RE = re.compile(rf"^{CONFIG_FILE_PATTERN}$")
_TMP_CHARS = string.ascii_letters + string.digits


def _html(body: str | bytes, status: int = 200) -> HttpResponse:
    """PHP's default answer: text/html in UTF-8. These paths share the
    portal's host name: "sandbox" keeps whatever a browser renders here away
    from the portal's origin (no scripts, no cookies, no storage) - the
    devices ignore the headers."""
    response = HttpResponse(body, status=status, content_type="text/html; charset=UTF-8")
    response["Content-Security-Policy"] = "sandbox"
    response["X-Content-Type-Options"] = "nosniff"
    return response


def _ip(value):
    try:
        return ipaddress.ip_address((value or "").strip())
    except ValueError:
        return None


def remote_ip(request) -> str | None:
    """The client: X-Real-IP when nginx (a private/loopback peer) sent the
    request, else the peer itself - a public peer can't pass one off."""
    peer = _ip(request.META.get("REMOTE_ADDR"))
    real = _ip(request.META.get("HTTP_X_REAL_IP"))
    if real is not None and peer is not None and (peer.is_private or peer.is_loopback):
        return str(real)
    return str(peer) if peer is not None else None


def auth_user(request) -> str | None:
    """The user name of the Basic Auth the station sent along ("" = a header
    that is no Basic Auth, None = none) - never the password. Logged with
    every event, to see which stations send the old credentials before
    nginx checks them again (manage.py geobase_senders)."""
    header = request.META.get("HTTP_AUTHORIZATION", "")
    if not header:
        return None
    scheme, _, value = header.partition(" ")
    if scheme.lower() != "basic":
        return ""
    try:
        decoded = base64.b64decode(value.strip(), validate=True).decode("latin-1")
    except (binascii.Error, ValueError):
        return ""
    return decoded.partition(":")[0][:64]


def log_event(request, site, kind, station="", name="", **detail) -> GeobaseEvent:
    if request is not None:
        detail.setdefault("auth_user", auth_user(request))
    return GeobaseEvent.objects.using("default").create(
        site=site,
        station=station,
        kind=kind,
        name=(name or "")[:255],
        remote_ip=remote_ip(request) if request is not None else None,
        detail=detail,
    )


def _now_text() -> str:
    """date("d.m.Y H:i:s") - server time (USE_TZ is off: local time)."""
    return datetime.now().strftime("%d.%m.%Y %H:%M:%S")


# ---------------------------------------------------------------- catch.php

def _schedule_import(site: str, relpath: str):
    from progeo.v1.legacy.geobase import imports

    if not imports.is_importable(site, relpath):
        return
    if getattr(settings, "GEOBASE_IMPORT_ASYNC", True):
        from progeo.tasks import import_geobase_upload

        transaction.on_commit(lambda: import_geobase_upload.delay(site, relpath, live=True), using="default")
    else:
        imports.import_upload(site, relpath, live=True)


@csrf_exempt
@require_http_methods(["POST"])
def catch_php(request, site):
    """catch.php: accept the uploaded file if its client-sent type is one of
    the site's and it is smaller than the site's limit - else answer nothing
    (PHP: no output). Stored under files/ only if the portal uses it
    (Site.keep), replacing a known one (lname files come again with every
    measurement); Afvalzorg moves DATA.TXT to files/smartex/. The answer is
    PHP's either way."""
    config = SITES[site]
    upload = request.FILES.get("file")
    if upload is None:
        log_event(request, site, GeobaseEvent.Kind.REJECTED, reason="no file")
        return _html("")

    name = upload.name or ""
    content_type = upload.content_type or ""
    if not name:
        # Django drops names like ".." (PHP: no file at all).
        log_event(request, site, GeobaseEvent.Kind.REJECTED, reason="no file name")
        return _html("")
    if content_type not in config.upload_types or not upload.size < config.max_size:
        reason = "type" if content_type not in config.upload_types else "size"
        log_event(request, site, GeobaseEvent.Kind.REJECTED, name=name, reason=reason,
                  content_type=content_type, size=upload.size)
        return _html("")

    temp_name = "/tmp/php" + "".join(secrets.choice(_TMP_CHARS) for _ in range(6))
    # Name and type come from the client: escaped (PHP echoed them raw).
    body = (
        f"Upload: {escape(name)}<br />Type: {escape(content_type)}<br />Size: {php_float(upload.size / 1024)} Kb<br />"
        f"Temp file: {temp_name}<br />"
    )
    stored_in = f"Stored in: {escape(storage.upload_relpath(site, name))}"
    if not config.keeps(name):
        log_event(request, site, GeobaseEvent.Kind.UPLOAD, name=name, stored=None,
                  content_type=content_type, size=upload.size)
        return _html(body + stored_in)

    target = storage.upload_dir(site) / name
    # DATA.TXT moves on to a new smartex file - always one more.
    new_file = not target.exists() or (config.smartex_copy and name == "DATA.TXT")
    limit = storage.over_limit(site, upload.size, new_file)
    if limit:
        # Not stored - answered like a failed store (PHP said "Stored in" then, too).
        wlog(f"{site}: {name} not stored - folder at its limit ({limit})", tag=TAG)
        log_event(request, site, GeobaseEvent.Kind.REJECTED, name=name, reason=f"limit: {limit}",
                  content_type=content_type, size=upload.size)
        mails.send_limit_warning(site, limit)
        return _html(body + stored_in)
    try:
        storage.write_atomic(target, upload.chunks())
    except OSError as error:
        # PHP: move_uploaded_file failed (e.g. a folder of that name) - it
        # still said "Stored in".
        elog(f"{site}: storing {name} failed: {error}", tag=TAG)
        log_event(request, site, GeobaseEvent.Kind.ERROR, name=name, reason=f"store failed: {error}")
        return _html(body + stored_in)
    body += stored_in
    storage.note_stored(site, upload.size, new_file)

    relpath = storage.upload_relpath(site, name)
    if config.smartex_copy and name == "DATA.TXT":
        moved = storage.smartex_target(site)
        moved.parent.mkdir(parents=True, exist_ok=True)
        target.replace(moved)
        relpath = moved.relative_to(storage.site_dir(site)).as_posix()

    log_event(request, site, GeobaseEvent.Kind.UPLOAD, name=name, stored=relpath,
              content_type=content_type, size=upload.size)
    ilog(f"{site}: {name} ({upload.size} bytes) -> {relpath}", tag=TAG)
    try:
        _schedule_import(site, relpath)
    except Exception as error:  # noqa: BLE001 - the upload is stored; a failed import must not fail it
        elog(f"{site}: scheduling the import of {relpath} failed: {error!r}", tag=TAG)
        log_event(request, site, GeobaseEvent.Kind.ERROR, name=name, reason=f"import not scheduled: {error!r}")
    return _html(body)


# ------------------------------------------------- Afvalzorg station scripts

def _station(site, code):
    return SITES[site].stations.get(code)


@csrf_exempt
@require_http_methods(["GET", "HEAD", "POST"])
def live_php(request, code):
    """files/live_<st>.php?E0=<status>: the geologger's hourly sign of life,
    e.g. "26121-10:49--1-1-14-10-messen" (date-time--...-state). No output."""
    status = request.GET.get("E0", "")
    log_event(request, "Afvalzorg", GeobaseEvent.Kind.LIVE, station=code, name=status)
    # The script ended with "?>\r\n\r\n": PHP prints a single "\r\n" of it.
    return _html("\r\n")


@csrf_exempt
@require_http_methods(["GET", "HEAD", "POST"])
def ack_php(request, code):
    """files/ack_<st>.php: mail ProGeo that the automatic measurement starts."""
    station = _station("Afvalzorg", code)
    sent = mails.send_ack(station, remote_ip(request), _now_text())
    log_event(request, "Afvalzorg", GeobaseEvent.Kind.ACK, station=code, mailed=sent)
    return _html("")


@csrf_exempt
@require_http_methods(["GET", "HEAD", "POST"])
def exec_php(request, code):
    """files/exec_<st>.php: mail the database named in lname_<st>.txt to the
    station's recipients (BCC ProGeo)."""
    station = _station("Afvalzorg", code)
    result = mails.send_exec(station)
    ok = result.sent or result.throttled
    log_event(request, "Afvalzorg", GeobaseEvent.Kind.EXEC if ok else GeobaseEvent.Kind.ERROR,
              station=code, name=result.file_name or "", recipients=len(result.recipients),
              attached=result.attached, throttled=result.throttled, reason=result.reason)
    return _html(result.php_body)


@require_http_methods(["GET", "HEAD"])
def config_file(request, name):
    """Afvalzorg/config<...>.txt|.bat: the station's measuring plan / command
    file, as stored in conf/ (bytes unchanged - CRLF)."""
    if not _CONFIG_RE.match(name):
        return HttpResponseNotFound()
    path = storage.conf_dir("Afvalzorg") / name
    try:
        data = path.read_bytes()
    except OSError:
        wlog(f"Afvalzorg: {name} requested but missing", tag=TAG)
        log_event(request, "Afvalzorg", GeobaseEvent.Kind.ERROR, name=name, reason="config file missing")
        return HttpResponseNotFound()
    log_event(request, "Afvalzorg", GeobaseEvent.Kind.CONFIG, name=name)
    content_type = "text/plain" if name.endswith(".txt") else "application/x-msdownload"
    return HttpResponse(data, content_type=content_type)


_C2_CONTENT_TYPES = {".TXT": "text/plain", ".BAT": "application/x-msdownload"}


@require_http_methods(["GET", "HEAD"])
def c2_download(request, name):
    """C2/COM.BAT, DATES.TXT, TIME.TXT, MEA1.DAT, com.bin: what the logger
    fetches (sites.C2_DOWNLOADS), as stored in conf/ (bytes unchanged)."""
    if name not in C2_DOWNLOADS:
        return HttpResponseNotFound()
    try:
        data = (storage.conf_dir("C2") / name).read_bytes()
    except OSError:
        wlog(f"C2: {name} requested but missing", tag=TAG)
        log_event(request, "C2", GeobaseEvent.Kind.ERROR, name=name, reason="download missing")
        return HttpResponseNotFound()
    log_event(request, "C2", GeobaseEvent.Kind.CONFIG, name=name)
    content_type = _C2_CONTENT_TYPES.get(name[-4:].upper(), "application/octet-stream")
    return HttpResponse(data, content_type=content_type)


# ------------------------------------------------------------ wdog / reply

_WDOG_BODY = "<html> \r\n<body> \r\n \r\n</body> \r\n</html> \r\n\r\n"


@csrf_exempt
@require_http_methods(["GET", "HEAD", "POST"])
def wdog_php(request, site):
    log_event(request, site, GeobaseEvent.Kind.WDOG,
              x_forwarded_for=request.META.get("HTTP_X_FORWARDED_FOR", ""))
    return _html(_WDOG_BODY)


@csrf_exempt
@require_http_methods(["GET", "POST"])
def reply_php(request):
    """stabi/reply.php: mail the posted Meldung to ProGeo (mails.send_reply -
    the PHP mailed the leak alarm's recipients); the whole message is logged."""
    message = request.POST.get("Meldung", "")
    sent = mails.send_reply(message)
    log_event(request, "stabi", GeobaseEvent.Kind.REPLY, name=message[:255], recipients=sent,
              message=message[:2000])
    # PHP echoed the message (unescaped - escaped here), then strlen($t) of
    # an undefined $t: 0.
    return _html(f"<html>\r\n<body>\r\n{escape(message)}<br>0<br></body>\r\n</html>\r\n\r\n")
