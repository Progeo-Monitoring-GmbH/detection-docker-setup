"""The root server's side of the node sync (docs/specs/node_sync.md): node
servers register with a one-time token, get an account of their own and from
then on fetch that account's project data and hand in their changes and
measurements (v1/viewsets/node_viewset.py).

The root decides: on a change made on both sides its state stays, only it
deletes locations and devices, and it hands out the project numbers."""

import hashlib
import hmac
import math
import secrets
import uuid
from datetime import datetime, timedelta

from django.db import DEFAULT_DB_ALIAS, transaction
from django.utils import timezone

from progeo.helper.basics import ilog, wlog
from progeo.helper.node_objects import (
    KINDS,
    PLAN_FILE_MAX_BYTES,
    PROTOCOL_VERSION,
    ApplyError,
    SyncSpace,
    plan_file_path,
    revision_of,
    same_fields,
    store_plan_file,
)
from progeo.v1.models import Account, ProgeoMeasurement, ProgeoNode

DB = DEFAULT_DB_ALIAS
TAG = "[NODE]"

REGISTRATION_VALID_DAYS = 7
ACCOUNT_NAME_MAX = Account._meta.get_field("name").max_length
# Objects of one push / measurements of one request - a node sends more in further requests.
PUSH_MAX_OBJECTS = 5000
MEASUREMENTS_MAX = 500
# Only the node deletes these on the root; locations and devices stay the root's.
NODE_DELETABLE = ("lageplan", "point")

MEASUREMENT_FLOATS = ("humidity", "temperature", "battery", "resistance_idc", "battery_v")


class NodeError(Exception):
    """A refused node request: `code` for the node, `reason` for its staff."""

    def __init__(self, code, reason, status=400):
        super().__init__(reason)
        self.code = code
        self.reason = reason
        self.status = status


def token_hash(value) -> str:
    return hashlib.sha256(str(value).encode()).hexdigest()


# ---------------------------------------------------------------------------- registration

def create_registration(label, valid_days=REGISTRATION_VALID_DAYS):
    """(node, token): a node server that may register once with `token`
    within `valid_days`. The token is shown now and never again."""
    label = (label or "").strip()
    if not label:
        raise ValueError("A label is needed (which node, where).")
    token = secrets.token_urlsafe(32)
    node = ProgeoNode.objects.using(DB).create(
        label=label[:ProgeoNode._meta.get_field("label").max_length],
        registration_hash=token_hash(token),
        registration_expires_at=timezone.now() + timedelta(days=max(1, int(valid_days))),
    )
    ilog(f"registration token for node {node.pk} ({node.label}) created", tag=TAG)
    return node, token


def register(token, account_name, info=None) -> dict:
    """Redeem a registration token: a new account named `account_name` and
    the node's own credentials ({"node", "secret", "account"}). The secret is
    handed out here and never again."""
    account_name = (account_name or "").strip() if isinstance(account_name, str) else ""
    if not account_name:
        raise NodeError("account_name_missing", "An account name is needed.")
    if len(account_name) > ACCOUNT_NAME_MAX:
        raise NodeError("account_name_too_long", f"The account name is limited to {ACCOUNT_NAME_MAX} characters.")
    if not isinstance(token, str) or not token.strip():
        raise NodeError("token_invalid", "The registration token is not valid.", status=403)

    with transaction.atomic(using=DB):
        node = ProgeoNode.objects.using(DB).select_for_update().filter(registration_hash=token_hash(token.strip())).first()
        if node is None or node.disabled:
            raise NodeError("token_invalid", "The registration token is not valid.", status=403)
        if node.is_registered:
            raise NodeError("token_used", "The registration token was already used.", status=403)
        if node.registration_expires_at and node.registration_expires_at <= timezone.now():
            raise NodeError("token_expired", "The registration token has expired.", status=403)
        if Account.objects.using(DB).filter(name__iexact=account_name).exists():
            raise NodeError("account_exists", "An account with this name already exists on the root server.")

        secret = secrets.token_urlsafe(32)
        node.uid = uuid.uuid4().hex
        account = Account.objects.using(DB).create(
            name=account_name, raw_hash=token_hash(f"node-account:{node.uid}"), db_name=DB,
        )
        node.account = account
        node.secret_hash = token_hash(secret)
        # registration_hash stays: a second try is answered "already used".
        node.registered_at = timezone.now()
        node.last_seen_at = node.registered_at
        node.info = _clean_info(info)
        node.save(using=DB)
    ilog(f"node {node.pk} ({node.label}) registered - account {account.pk} ({account.name}) created", tag=TAG)
    return {
        "version": PROTOCOL_VERSION,
        "node": node.uid,
        "secret": secret,
        "account": {"name": account.name, "raw_hash": account.raw_hash},
    }


def _clean_info(info) -> dict:
    """What a node says about itself - short strings only."""
    if not isinstance(info, dict):
        return {}
    return {
        str(key)[:40]: str(value)[:200]
        for key, value in list(info.items())[:10]
        if isinstance(value, (str, int, float)) and not isinstance(value, bool)
    }


def authenticate(uid, secret):
    """The registered, enabled node of these credentials, else None."""
    if not uid or not secret:
        return None
    node = ProgeoNode.objects.using(DB).select_related("account").filter(uid=uid).first()
    if node is None or not node.secret_hash or node.account_id is None:
        return None
    if not hmac.compare_digest(node.secret_hash, token_hash(secret)):
        return None
    return node


def mark_seen(node):
    ProgeoNode.objects.using(DB).filter(pk=node.pk).update(last_seen_at=timezone.now())


def set_disabled(node, disabled: bool):
    ProgeoNode.objects.using(DB).filter(pk=node.pk).update(disabled=disabled)
    node.disabled = disabled
    ilog(f"node {node.pk} ({node.label}) {'disabled' if disabled else 'enabled'}", tag=TAG)


# ---------------------------------------------------------------------------- project data

def _space(node) -> SyncSpace:
    space = SyncSpace(node.account, node=node, authority=True).collect()
    space.drop_missing_rows()
    return space


def _objects(space):
    return [
        {"kind": entry.kind, "uid": entry.uid, "hash": entry.hash, "data": entry.payload}
        for kind in KINDS
        for entry in sorted(space.entries.values(), key=lambda entry: entry.uid)
        if entry.kind == kind
    ]


def snapshot(node, known_revision=None) -> dict:
    """The account's project data as the node should have it. With the
    revision the node already holds: only {"changed": false}."""
    space = _space(node)
    revision = revision_of(space.entries.values())
    if known_revision and known_revision == revision:
        return {"version": PROTOCOL_VERSION, "revision": revision, "changed": False}
    return {"version": PROTOCOL_VERSION, "revision": revision, "changed": True, "objects": _objects(space)}


def push(node, objects) -> dict:
    """Take over a node's changes, one result per object:
    applied (with "data" where the root stored something else, "needs_file"
    for a Lageplan whose file must follow), deleted, conflict (the root's
    state changed meanwhile - it stays, here it is), gone (the root no longer
    has the object) or refused (with the reason)."""
    if not isinstance(objects, list):
        raise NodeError("invalid", '"objects" must be a list.')
    if len(objects) > PUSH_MAX_OBJECTS:
        raise NodeError("too_many", f"At most {PUSH_MAX_OBJECTS} objects per request.", status=413)
    space = _space(node)
    results = [_push_one(space, item) for item in objects]
    space.flush_rows()
    if any(result["status"] in ("applied", "deleted") for result in results):
        from progeo.helper.cacher import forget_location_answers

        forget_location_answers()
    return {"version": PROTOCOL_VERSION, "results": results, "revision": revision_of(space.entries.values())}


def _push_one(space, item) -> dict:
    item = item if isinstance(item, dict) else {}
    kind, uid, base = item.get("kind"), item.get("uid"), item.get("base") or None
    result = {"kind": kind, "uid": uid}
    entry = space.entries.get((kind, uid))
    try:
        if item.get("deleted"):
            if kind not in NODE_DELETABLE:
                raise ApplyError("only the root server deletes locations and devices", code="root_only")
            if entry is None:
                return {**result, "status": "gone"}
            if base != entry.hash:
                return {**result, "status": "conflict", "hash": entry.hash, "data": entry.payload}
            with transaction.atomic(using=DB):
                space.delete(kind, uid)
            return {**result, "status": "deleted"}

        data = item.get("data")
        if entry is None and base:
            # The node had it from here - the root dropped it meanwhile.
            return {**result, "status": "gone"}
        if entry is not None and base != entry.hash and not same_fields(data, entry.payload):
            return {**result, "status": "conflict", "hash": entry.hash, "data": entry.payload}
        with transaction.atomic(using=DB):
            entry = space.apply(kind, uid, data)
        result.update(status="applied", hash=entry.hash)
        if not same_fields(data, entry.payload):
            result["data"] = entry.payload
        if kind == "lageplan" and _file_differs(data, entry.payload):
            result["needs_file"] = True
        return result
    except ApplyError as exc:
        wlog(f"node {space.node.pk}: {kind} {uid} refused - {exc}", tag=TAG)
        return {**result, "status": "refused", "code": exc.code, "reason": str(exc)}


def _file_differs(theirs, ours) -> bool:
    """The node's Lageplan has a file the root's row doesn't hold (yet)."""
    wanted = theirs.get("file") if isinstance(theirs, dict) else None
    if not isinstance(wanted, dict) or not wanted.get("sha256"):
        return False
    return (ours.get("file") or {}).get("sha256") != wanted["sha256"]


def _plan_entry(node, uid):
    space = _space(node)
    entry = space.entries.get(("lageplan", uid))
    if entry is None:
        raise NodeError("not_found", "Lageplan not found.", status=404)
    return space, entry


def plan_file(node, uid):
    """(path, ext) of a shared Lageplan's file."""
    _space_, entry = _plan_entry(node, uid)
    path = plan_file_path(entry.obj)
    if not path or not entry.payload.get("file"):
        raise NodeError("not_found", "The Lageplan has no file.", status=404)
    return path, entry.payload["file"]["ext"]


def store_file(node, uid, upload, ext) -> dict:
    """The file of a Lageplan the node pushed. Returns the plan's new state."""
    space, entry = _plan_entry(node, uid)
    if upload is None:
        raise NodeError("invalid", 'The file is missing (form field "file").')
    if upload.size > PLAN_FILE_MAX_BYTES:
        raise NodeError("too_large", f"Lageplan files are limited to {PLAN_FILE_MAX_BYTES // (1024 * 1024)} MB.", status=413)
    try:
        store_plan_file(entry.obj, entry.db, upload, ext)
    except ApplyError as exc:
        raise NodeError(exc.code, str(exc)) from None
    entry = space.refresh("lageplan", uid)
    space.flush_rows()
    from progeo.helper.cacher import forget_location_answers

    forget_location_answers()
    return {"version": PROTOCOL_VERSION, "hash": entry.hash, "data": entry.payload}


# ---------------------------------------------------------------------------- measurements

def store_measurements(node, items) -> dict:
    """Store a node's measurements as new rows - each once: a measurement the
    root already holds (same node, same id there) counts as "duplicate".
    Results per measurement: stored, duplicate, unknown_device or invalid."""
    from progeo.helper.alarm_evaluation import evaluate_measurement_instantly

    if not isinstance(items, list):
        raise NodeError("invalid", '"measurements" must be a list.')
    if len(items) > MEASUREMENTS_MAX:
        raise NodeError("too_many", f"At most {MEASUREMENTS_MAX} measurements per request.", status=413)
    space = _space(node)
    results = []
    for item in items:
        item = item if isinstance(item, dict) else {}
        remote_id = item.get("id")
        result = {"id": remote_id}
        device = space.entries.get(("device", item.get("device")))
        fetched = _parse_time(item.get("last_fetched"))
        if device is None:
            results.append({**result, "status": "unknown_device"})
            continue
        if fetched is None or not isinstance(remote_id, int) or isinstance(remote_id, bool):
            results.append({**result, "status": "invalid"})
            continue
        origin = {"node": node.pk, "id": remote_id}
        known = ProgeoMeasurement.objects.using(device.db).filter(
            device_id=device.obj.pk, last_fetched=fetched, raw_data__forwarded_from=origin,
        )
        if known.exists():
            results.append({**result, "status": "duplicate"})
            continue
        try:
            measurement = _build_measurement(device.obj, item, fetched, origin)
        except (TypeError, ValueError):
            results.append({**result, "status": "invalid"})
            continue
        # last_fetched=False keeps the node's measurement time (RootModel.save sets "now" otherwise).
        measurement.save(using=device.db, last_fetched=False)
        evaluate_measurement_instantly(measurement, device.db)
        results.append({**result, "status": "stored"})
    return {"version": PROTOCOL_VERSION, "results": results}


def _build_measurement(device, item, fetched, origin):
    raw_data = item.get("raw_data") if isinstance(item.get("raw_data"), dict) else {}
    measurement = ProgeoMeasurement(
        device_id=device.pk,
        project_id=_optional(item.get("project_id"), int),
        is_watching=bool(item.get("is_watching")),
        archived=bool(item.get("archived")),
        eigenpotenzial=_int_list(item.get("eigenpotenzial")),
        wirkpotenzial=_int_list(item.get("wirkpotenzial")),
        raw_data={**raw_data, "forwarded_from": origin},
    )
    for name in MEASUREMENT_FLOATS:
        setattr(measurement, name, _optional(item.get(name), float))
    measurement.last_fetched = fetched
    measurement.last_updated = _parse_time(item.get("last_updated"))
    return measurement


def _optional(value, cast):
    if value is None or isinstance(value, bool):
        return None
    value = cast(value)
    return None if isinstance(value, float) and not math.isfinite(value) else value


def _int_list(values):
    if values is None:
        return None
    if not isinstance(values, list):
        raise TypeError("not a list")
    return [int(value) for value in values]


def _parse_time(value):
    """A measurement time as the node sends it (ISO, naive like every time here)."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed.replace(tzinfo=None) if parsed.tzinfo is not None and not _use_tz() else parsed


def _use_tz() -> bool:
    from django.conf import settings

    return bool(settings.USE_TZ)
