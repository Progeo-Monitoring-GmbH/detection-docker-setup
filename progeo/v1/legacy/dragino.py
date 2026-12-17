"""The Dragino receiver of the old system, now in the portal:

    POST /dragino/dragino.php?data_dragino=122     (1NCE data streamer, JSON body)

The 1NCE platform posts every Dragino PS-NB packet of every project here.
Until now legacyPro's dragino.php appended them to dragino.txt and the portal
imported that log (helper/dragino_log.py, helper/dragino_ingest.py sync).
This endpoint stores each packet right away, the same way as that import:
registered IMEIs go to their measuring point, the others stay unconverted on
a placeholder device (helper/dragino_ingest.py ingest_packets). A packet that
also arrives through the log or the IMEI endpoint is stored once.

Every request is also appended to DRAGINO_RECEIVER_LOG in dragino.txt's own
format. That keeps the raw packets: `manage.py dragino sync --source <file>
--apply` imports them again (values already stored are skipped).

Like the old PHP script: no authentication, and no redirect to https (nginx
serves the path on port 80 and before its *.php scanner block,
docker/nginx/nginx.conf and conf.d/progeo.conf.template; Django exempts it from
SECURE_SSL_REDIRECT). The platform only needs a 2xx answer: anything else makes
it send the packet again, so a packet that could not be stored is answered 500.
"""
import json
import os
import threading
from datetime import UTC, datetime

from django.conf import settings
from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_http_methods

from progeo.helper.basics import elog, ilog, wlog
from progeo.helper.dragino_log import packet_of

_log_lock = threading.Lock()


def _entry(request, body_text):
    """One request in dragino.txt's format (helper/dragino_log.py parse_log)."""
    query = json.dumps(dict(request.GET.items()), ensure_ascii=False)
    agent = request.META.get("HTTP_USER_AGENT", "")
    return (f"-----------------------------\n"
            f"Time: {datetime.now().astimezone().isoformat(timespec='seconds')}\n"
            f"Method: {request.method}\n"
            f"URI: {request.get_full_path()}\n"
            f"Query: {query}\n"
            f"Headers:\n  User-Agent: {agent}\n  Remote-Addr: {request.META.get('REMOTE_ADDR', '')}\n"
            f"Body:\n{body_text}\n\n")


def _append_log(request, body_text):
    path = settings.DRAGINO_RECEIVER_LOG
    if not path:
        return
    entry = _entry(request, body_text)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with _log_lock, open(path, "a", encoding="utf-8") as file:
            file.write(entry)
    except OSError as exc:
        elog(f"dragino.php: request not written to {path} ({exc!r})", tag="[DRAGINO]")


def _text(message, status=200):
    return HttpResponse(message, status=status, content_type="text/plain; charset=UTF-8")


@csrf_exempt
@require_http_methods(["GET", "POST"])
def dragino_php(request):
    data_dragino = request.GET.get("data_dragino")
    body_text = request.body.decode("utf-8", "replace")
    _append_log(request, body_text)

    if request.method != "POST":
        return _text("OK")
    try:
        body = json.loads(body_text) if body_text.strip() else None
    except ValueError:
        wlog(f"dragino.php from {request.META.get('REMOTE_ADDR')}: no JSON body: {body_text[:200]!r}", tag="[DRAGINO]")
        return _text("no JSON body", status=400)

    packet = packet_of(body, data_dragino)
    if packet is None:
        # Lifecycle and test messages of the platform: logged, nothing to store.
        kind = body.get("type") if isinstance(body, dict) else None
        ilog(f"dragino.php: no telemetry ({kind or 'unknown'}), not stored", tag="[DRAGINO]")
        return _text("OK")
    if packet.received is None:
        packet.received = datetime.now(UTC)

    from progeo.helper.dragino_ingest import ingest_packets

    try:
        result = ingest_packets([packet], apply=True)
    except Exception as exc:  # noqa: BLE001 - answered 500, so the platform sends it again
        elog(f"dragino.php: {packet.imei} packet {packet.id} not stored: {exc!r}", tag="[DRAGINO]")
        return _text("not stored", status=500)
    stored = sum(item["new"] for item in result["assigned"])
    unassigned = sum(item.get("new", 0) for item in result["unassigned"])
    ilog(f"dragino.php: {packet.imei} packet {packet.id}: {stored} values stored"
         f"{f', {unassigned} unassigned' if unassigned else ''}"
         f"{', outside validity' if result['outside_validity'] else ''}", tag="[DRAGINO]")
    if result["errors"]:
        return _text("not stored", status=500)
    return _text("OK")
