"""The packet log of the old Dragino receiver: data-progeo.net/dragino/
dragino.php appends every request it gets (the 1NCE data streamer posts all
Dragino packets of all projects there) to dragino.txt; the file is rotated
to dragino_old.txt now and then. One entry:

    -----------------------------
    Time: 2026-02-13T09:36:23+01:00      (server time, CET)
    Method: POST
    URI: /dragino/dragino.php?data_dragino=122
    Query: {"data_dragino":"122"}
    Headers: ...
    Body:
    {"payload":{"type":"JSON","value":{"1":[idc,vdc,"2026/02/13 08:33:24"],...,
     "IMEI":"...","battery":3.614,"signal":13,...}},"received":"<ms>","id":"1-...",
     "type":"TELEMETRY_DATA","device":{"iccid":"...",...}}

parse_log() reads every entry on its own: a broken one is counted and
skipped, never the rest of the file (the previous parser stopped at the first
body whose payload value was a text). read_new() reads only what was
appended since the last run (HTTP Range, byte offset in SystemConfig
"dragino_import"), the end of the old file first after a rotation.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import ssl
from collections import Counter
from dataclasses import dataclass, field
from datetime import UTC, datetime
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.db import DEFAULT_DB_ALIAS

from progeo.helper.basics import wlog

LOG_BASE_URL = os.getenv("DRAGINO_LOG_BASE_URL", "https://data-progeo.net/dragino/").rstrip("/") + "/"
CURRENT, ARCHIVE = "dragino.txt", "dragino_old.txt"
STATE_KEY = "dragino_import"
# The first bytes identify a file: changed -> it was rotated.
HEAD_BYTES = 512
TIMEOUT = 60

# A separator line: dashes, optionally in markdown fences (older entries).
_SEPARATOR = re.compile(rb"^[ \t]*`{0,3}[ \t]*-{10,}[ \t]*`{0,3}[ \t]*\r?$", re.MULTILINE)
_BODY = re.compile(rb"^Body:[ \t]*\r?$", re.MULTILINE)


@dataclass
class Packet:
    """One telemetry packet of a Dragino."""

    id: str | None
    imei: str
    value: dict
    received: datetime | None
    iccid: str | None = None
    data_dragino: str | None = None
    body: dict = field(default_factory=dict, repr=False)


def received_at(body):
    try:
        return datetime.fromtimestamp(int(body.get("received")) / 1000, UTC)
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def packet_of(body, data_dragino=None):
    """The Packet of a request body, None if it is no Dragino telemetry
    (lifecycle and test messages, a payload value that is no object)."""
    if not isinstance(body, dict):
        return None
    payload = body.get("payload")
    value = payload.get("value") if isinstance(payload, dict) else None
    if not isinstance(value, dict):
        value = body if body.get("IMEI") else None  # a bare payload value
    if not isinstance(value, dict) or not str(value.get("IMEI") or "").strip():
        return None
    device = body.get("device") if isinstance(body.get("device"), dict) else {}
    return Packet(
        id=str(body["id"]) if body.get("id") else None,
        imei=str(value["IMEI"]).strip(),
        value=value,
        received=received_at(body),
        iccid=str(device["iccid"]) if device.get("iccid") else None,
        data_dragino=data_dragino,
        body=body,
    )


def _header(block, name):
    match = re.search(rb"^" + name + rb":[ \t]*(.*?)\r?$", block, re.MULTILINE)
    return match.group(1).decode("utf-8", "replace").strip() if match else None


def _data_dragino(block):
    uri = _header(block, b"URI") or ""
    match = re.search(r"data_dragino=([^&\s]+)", uri)
    return match.group(1) if match else None


def _body_json(block):
    """The JSON body of an entry: after "Body:", else the JSON object the
    block ends with. None if there is none; ValueError if it is broken."""
    match = _BODY.search(block)
    if match:
        text = block[match.end():].decode("utf-8", "replace").strip().strip("`").strip()
        return json.loads(text) if text else None
    text = block.decode("utf-8", "replace")
    start = text.find("{")
    return json.loads(text[start:].strip().strip("`").strip()) if start >= 0 else None


def blocks(data: bytes):
    """[(start, end)] byte ranges of the entries in `data`."""
    ranges, previous = [], 0
    for match in _SEPARATOR.finditer(data):
        if match.start() > previous:
            ranges.append((previous, match.start()))
        previous = match.end()
    if previous < len(data):
        ranges.append((previous, len(data)))
    return [(start, end) for start, end in ranges if data[start:end].strip()]


def parse_log(data: bytes, final=True):
    """(packets, stats, consumed): the telemetry packets of a log part in
    file order, each platform message id once. stats counts the entries by
    outcome. consumed is how many bytes were read completely: with
    final=False a broken last entry is taken as still being written and left
    for the next run."""
    if isinstance(data, str):
        data = data.encode("utf-8")
    stats, packets, seen, broken = Counter(), [], set(), []
    ranges = blocks(data)
    consumed = len(data)
    for number, (start, end) in enumerate(ranges):
        block = data[start:end]
        stats["entries"] += 1
        method = _header(block, b"Method")
        if method is not None and method.upper() != "POST":
            stats["not a POST"] += 1
            continue
        try:
            body = _body_json(block)
        except ValueError:
            if not final and number == len(ranges) - 1:
                consumed = start
                stats["incomplete (next run)"] += 1
                break
            stats["broken JSON"] += 1
            broken.append((_header(block, b"Time"), block[-120:]))
            continue
        if body is None:
            stats["no body"] += 1
            continue
        packet = packet_of(body, _data_dragino(block))
        if packet is None:
            payload = body.get("payload") if isinstance(body, dict) else None
            if isinstance(payload, dict) and payload.get("encoding"):
                # Binary uplink (January 2026, before the sensors sent JSON).
                stats[f"binary payload ({payload['encoding']}, not decoded)"] += 1
                continue
            kind = body.get("type") if isinstance(body, dict) else None
            stats[f"no telemetry ({kind or 'unknown'})"] += 1
            continue
        if packet.id and packet.id in seen:
            stats["logged twice"] += 1
            continue
        seen.add(packet.id)
        stats["packets"] += 1
        packets.append(packet)
    for logged, tail in broken[:5]:
        wlog(f"dragino log: broken entry at {logged}: ...{tail!r}", tag="[DRAGINO]")
    if len(broken) > 5:
        wlog(f"dragino log: {len(broken) - 5} more broken entries", tag="[DRAGINO]")
    return packets, stats, consumed


# ---------------------------------------------------------------------------- incremental reading

def _open(url, start=None, end=None):
    """(status, body bytes, total size or None) of a GET, from byte `start`
    (to `end`, inclusive) if given. Falls back to an unverified TLS context
    for the server's incomplete chain, like the other legacy fetches."""
    headers = {"User-Agent": "progeo-dragino-import/1.0"}
    if start is not None:
        headers["Range"] = f"bytes={start}-{'' if end is None else end}"
    request = Request(url, headers=headers)

    def read(context=None):
        try:
            with urlopen(request, timeout=TIMEOUT, context=context) as response:
                body = response.read()
                total = None
                content_range = response.headers.get("Content-Range") or ""
                if "/" in content_range and content_range.rsplit("/", 1)[1].isdigit():
                    total = int(content_range.rsplit("/", 1)[1])
                elif response.status == 200:
                    total = len(body)
                return response.status, body, total
        except HTTPError as exc:
            if exc.code == 416:  # range beyond the end: the file got shorter
                content_range = exc.headers.get("Content-Range") or ""
                total = content_range.rsplit("/", 1)[1] if "/" in content_range else ""
                return 416, b"", int(total) if total.isdigit() else None
            raise

    try:
        return read()
    except URLError as exc:
        if not isinstance(exc.reason, ssl.SSLCertVerificationError):
            raise
    return read(ssl._create_unverified_context())


def fetch_from(url, offset):
    """(bytes from `offset` on, total size). A server ignoring Range answers
    the whole file - cut here."""
    status, body, total = _open(url, offset)
    if status == 200:
        return body[offset:], len(body)
    return body, total


def file_head(url, length=HEAD_BYTES):
    """(hash, length) of the first `length` bytes (fewer while the file is
    shorter) - compared over the same length on the next run."""
    _status, body, _total = _open(url, 0, length - 1)
    body = body[:length]
    return hashlib.sha1(body).hexdigest(), len(body)


def load_state():
    from progeo.v1.models import SystemConfig

    row = SystemConfig.objects.using(DEFAULT_DB_ALIAS).filter(key=STATE_KEY).first()
    return dict(row.value or {}) if row else {}


def save_state(state):
    from progeo.v1.models import SystemConfig

    SystemConfig.objects.using(DEFAULT_DB_ALIAS).update_or_create(key=STATE_KEY, defaults={"value": state})


def read_new(state, base_url=LOG_BASE_URL):
    """The log parts appended since `state` (load_state()): [(name, bytes,
    final)] plus the state to save once they are imported. After a rotation
    (the current file's first bytes changed, or it is shorter than the
    offset) the rest of the archive comes first, then the new file from 0."""
    current = state.get(CURRENT) or {}
    offset = int(current.get("offset") or 0)
    rotated = False
    if current.get("head"):
        same_part, _ = file_head(base_url + CURRENT, int(current.get("head_length") or HEAD_BYTES))
        rotated = same_part != current["head"]
    head, head_length = file_head(base_url + CURRENT)
    data, total = fetch_from(base_url + CURRENT, 0 if rotated else offset)
    if not rotated and total is not None and total < offset:
        rotated = True
        data, total = fetch_from(base_url + CURRENT, 0)
    parts = []
    if rotated:
        old, _ = fetch_from(base_url + ARCHIVE, offset)
        parts.append((ARCHIVE, old, True))
        offset = 0
    parts.append((CURRENT, data, False))
    new_state = {**state, CURRENT: {"offset": offset, "head": head, "head_length": head_length, "size": total},
                 "rotated": rotated}
    return parts, new_state
