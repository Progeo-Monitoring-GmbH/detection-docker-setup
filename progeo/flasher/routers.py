"""The routers of the LUA Flasher (docs/specs/lua_flasher.md section 3): the record
(RouterStore.json of the app), its credentials (versioned, encrypted), the
installation reports and the router backups.

Every write is idempotent - the app sends from a queue and repeats a job
whose answer got lost: the record is an upsert, credentials get a new
version only when they differ from the newest, reports and backups are
unique by (serial, created)."""

import base64
import binascii
import hashlib
import json

from django.db import IntegrityError, transaction

from progeo.flasher import crypto, reports
from progeo.flasher.common import DB, audit, bad_request, check_serial, json_object, parse_time, t
from progeo.flasher.models import (
    FlasherAssignment,
    FlasherAudit,
    RouterBackup,
    RouterCredentials,
    RouterRecord,
    RouterReport,
)

Action = FlasherAudit.Action

# The record's fields with their own column - strings (max. length) ...
STRING_FIELDS = {
    "model": 255, "product_code": 255, "imei": 255, "mac": 255, "batch": 255, "firmware": 255,
    "cert_fingerprint": 255, "username": 255, "last_seen": 64, "note": 20000,
}
# ... and JSON values (objects; the template ones any scalar).
OBJECT_FIELDS = ("access", "pending_access", "factory_access", "overrides")
SCALAR_FIELDS = ("template_id", "template_version")
# Never stored with the record: the path has the serial, credentials go
# through POST .../credentials/ (encrypted).
DROPPED_FIELDS = ("serial", "credentials")
MAX_EXTRA_BYTES = 64 * 1024

CREDENTIAL_FIELDS = (
    "username", "password", "pending_password", "factory_password",
    "template_wifi_key", "wifi_key", "pending_wifi_key", "factory_wifi_key",
)
MAX_CREDENTIALS_BYTES = 16 * 1024

MAX_REPORT_BYTES = 512 * 1024
MAX_BACKUP_BYTES = 10 * 1024 * 1024


def is_secret_name(name):
    """A key that names a secret: the app removes them from access/... - the
    server drops what still comes, it never stores one in plain text."""
    name = str(name).lower()
    return (name in ("key", "psk", "pwd", "pass", "passphrase", "secret", "token")
            or name.endswith(("_key", "_pwd", "_psk", "_secret", "_token"))
            or "password" in name)


def is_secret(key, value):
    """A secret value: text under a secret's name ("own_password": true is none)."""
    return isinstance(value, str) and is_secret_name(key)


def without_secrets(value):
    if isinstance(value, dict):
        return {key: without_secrets(item) for key, item in value.items() if not is_secret(key, item)}
    if isinstance(value, list):
        return [without_secrets(item) for item in value]
    return value


def _json_size(value):
    return len(json.dumps(value, ensure_ascii=False).encode())


# ---------------------------------------------------------------------------- record

def find(serial):
    return RouterRecord.objects.using(DB).filter(serial=check_serial(serial)).first()


def record_answer(record):
    """The record as the app stores it (without credentials)."""
    answer = dict(record.extra or {})
    answer["serial"] = record.serial
    for field in (*STRING_FIELDS, *OBJECT_FIELDS, *SCALAR_FIELDS):
        answer[field] = getattr(record, field)
    return answer


def _clean_record(data):
    """{column: value} and the unknown fields of a POST body - only the keys
    it has (a missing one stays as it is, null empties it)."""
    columns, extra = {}, {}
    for key, value in data.items():
        if key in DROPPED_FIELDS:
            continue
        if key in STRING_FIELDS:
            if value is not None and not isinstance(value, str):
                raise bad_request(t(f"{key}: Text erwartet.", f"{key}: text expected."))
            if value is not None and len(value) > STRING_FIELDS[key]:
                raise bad_request(t(f"{key}: zu lang (höchstens {STRING_FIELDS[key]} Zeichen).",
                                    f"{key}: too long (at most {STRING_FIELDS[key]} characters)."))
            columns[key] = value
        elif key in OBJECT_FIELDS:
            if value is not None and not isinstance(value, dict):
                raise bad_request(t(f"{key}: JSON-Objekt erwartet.", f"{key}: JSON object expected."))
            columns[key] = without_secrets(value)
        elif key in SCALAR_FIELDS:
            if isinstance(value, dict | list):
                raise bad_request(t(f"{key}: einzelner Wert erwartet.", f"{key}: single value expected."))
            columns[key] = value
        elif not is_secret(key, value):
            extra[key] = without_secrets(value)
    return columns, extra


def _locked(serial):
    """The record of `serial`, locked for this transaction - created if new."""
    record = RouterRecord.objects.using(DB).select_for_update().filter(serial=serial).first()
    if record is None:
        try:
            with transaction.atomic(using=DB):
                RouterRecord.objects.using(DB).create(serial=serial)
        except IntegrityError:
            pass  # created at the same moment by another request
        record = RouterRecord.objects.using(DB).select_for_update().get(serial=serial)
    return record


def save_record(serial, data, user):
    """POST routers/<serial>/: upsert. Returns the stored record's answer."""
    check_serial(serial)
    json_object(data)
    if "serial" in data and str(data["serial"]) != serial:
        raise bad_request(t("Seriennummer im Body passt nicht zum Pfad.", "Serial number in the body does not match the path."))
    columns, extra = _clean_record(data)
    with transaction.atomic(using=DB):
        record = _locked(serial)
        for field, value in columns.items():
            setattr(record, field, value)
        merged = {**(record.extra or {}), **extra}
        if _json_size(merged) > MAX_EXTRA_BYTES:
            raise bad_request(t("Zu viele unbekannte Felder.", "Too many unknown fields."))
        record.extra = merged
        record.updated_by = user if getattr(user, "is_authenticated", False) else None
        record.save(using=DB)
        audit(user, Action.ROUTER_SAVED, serial=serial, fields=sorted([*columns, *extra]))
    return record_answer(record)


def list_records(changed_since=None):
    rows = RouterRecord.objects.using(DB).order_by("serial")
    if changed_since is not None:
        rows = rows.filter(updated_at__gte=changed_since)
    return [record_answer(record) for record in rows]


# ---------------------------------------------------------------------------- credentials

def credentials_assigned(user, record):
    """Whether staff assigned the router to `user` with its credentials."""
    return bool(getattr(user, "is_authenticated", False)) and FlasherAssignment.objects.using(DB).filter(
        user=user, router=record, include_credentials=True).exists()


def latest_credentials(record):
    """(version, credentials) of the newest version, None without any.
    crypto.Unreadable when it cannot be decrypted - never handed out as
    "empty"."""
    newest = RouterCredentials.objects.using(DB).filter(router=record).order_by("-version").first()
    if newest is None:
        return None
    return newest.version, crypto.decrypt_json(newest.secret)


def _clean_credentials(data):
    json_object(data, t("Zugangsdaten", "Credentials"))
    for field in CREDENTIAL_FIELDS:
        if field not in data:
            raise bad_request(t(f"Zugangsdaten: {field} fehlt (null ist erlaubt).",
                                f"Credentials: {field} is missing (null is allowed)."))
        if data[field] is not None and not isinstance(data[field], str):
            raise bad_request(t(f"Zugangsdaten: {field} muss Text oder null sein.",
                                f"Credentials: {field} must be text or null."))
    if _json_size(data) > MAX_CREDENTIALS_BYTES:
        raise bad_request(t("Zugangsdaten: zu groß.", "Credentials: too large."))
    return dict(data)


def store_credentials(serial, data, user):
    """POST routers/<serial>/credentials/: a new version when they differ
    from the newest one (also when the newest can't be decrypted - it stays
    as it is). Returns (version, created)."""
    from progeo.helper.basics import elog

    check_serial(serial)
    cleaned = _clean_credentials(data)
    with transaction.atomic(using=DB):
        record = _locked(serial)
        newest = RouterCredentials.objects.using(DB).filter(router=record).order_by("-version").first()
        previous = None
        if newest is not None:
            try:
                previous = crypto.decrypt_json(newest.secret)
            except crypto.Unreadable:
                elog(f"Router {serial}: credentials version {newest.version} cannot be decrypted - "
                     "stored the new version next to it", tag="[FLASHER]")
        if previous is not None and previous == cleaned:
            audit(user, Action.CREDENTIALS_STORED, serial=serial, version=newest.version, new_version=False)
            return newest.version, False
        changed = sorted(key for key in {*cleaned, *(previous or {})}
                         if previous is None or previous.get(key) != cleaned.get(key))
        version = (newest.version if newest else 0) + 1
        RouterCredentials.objects.using(DB).create(
            router=record, version=version, secret=crypto.encrypt_json(cleaned), changed_fields=changed,
            created_by=user if getattr(user, "is_authenticated", False) else None,
        )
        audit(user, Action.CREDENTIALS_STORED, serial=serial, version=version, new_version=True, changed=changed)
    return version, True


# ---------------------------------------------------------------------------- reports and backups

def _created(data, serial):
    json_object(data)
    if "serial" in data and str(data["serial"]) != serial:
        raise bad_request(t("Seriennummer im Body passt nicht zum Pfad.", "Serial number in the body does not match the path."))
    text = data.get("created")
    created = parse_time(text, "created")
    if len(text) > 64:
        raise bad_request(t("created: zu lang.", "created: too long."))
    return created, text


def store_report(serial, data, user):
    """POST routers/<serial>/reports/ - once per (serial, created), as sent,
    with the values read from it (reports.extract - never a reason to refuse
    a report). Returns created."""
    from progeo.helper.basics import wlog

    check_serial(serial)
    created, text = _created(data, serial)
    if _json_size(data) > MAX_REPORT_BYTES:
        raise bad_request(t("Bericht zu groß.", "Report too large."))
    columns = reports.extract(data)
    with transaction.atomic(using=DB):
        record = _locked(serial)
        _report, new = RouterReport.objects.using(DB).get_or_create(
            router=record, created=created,
            defaults={"created_text": text, "data": data,
                      "received_by": user if getattr(user, "is_authenticated", False) else None, **columns},
        )
        audit(user, Action.REPORT_STORED, serial=serial, created=text, new=new)
    if new and columns["wifi_problem"]:
        wlog(f"Router {serial}, report {text}: WLAN-Messung unvollstaendig - {columns['wifi_problem']}",
             tag="[FLASHER]")
    return new


TOO_LARGE_BACKUP = t("Sicherung zu groß (höchstens 10 MB).", "Backup too large (at most 10 MB).")


def _backup_content(data):
    file_name = data.get("file_name")
    if not isinstance(file_name, str) or not file_name.strip() or len(file_name) > 255:
        raise bad_request(t("file_name fehlt oder ist zu lang.", "file_name is missing or too long."))
    encoded = data.get("content_base64")
    if not isinstance(encoded, str) or not encoded:
        raise bad_request(t("content_base64 fehlt.", "content_base64 is missing."))
    # Android's Base64.DEFAULT breaks lines - whitespace is no content.
    encoded = "".join(encoded.split())
    if len(encoded) > (MAX_BACKUP_BYTES + 2) // 3 * 4:
        raise bad_request(TOO_LARGE_BACKUP)
    try:
        content = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise bad_request(t("content_base64 ist kein gültiges Base64.", "content_base64 is not valid Base64.")) from None
    if not content:
        raise bad_request(t("Sicherung ist leer.", "Backup is empty."))
    if len(content) > MAX_BACKUP_BYTES:
        raise bad_request(TOO_LARGE_BACKUP)
    return file_name.strip(), content


def store_backup(serial, data, user):
    """POST routers/<serial>/backups/ - encrypted, once per (serial, created).
    Returns created."""
    check_serial(serial)
    created, text = _created(data, serial)
    file_name, content = _backup_content(data)
    with transaction.atomic(using=DB):
        record = _locked(serial)
        if RouterBackup.objects.using(DB).filter(router=record, created=created).exists():
            audit(user, Action.BACKUP_STORED, serial=serial, created=text, new=False)
            return False
        RouterBackup.objects.using(DB).create(
            router=record, created=created, created_text=text, file_name=file_name, size=len(content),
            sha256=hashlib.sha256(content).hexdigest(), content=crypto.encrypt_bytes(content),
            received_by=user if getattr(user, "is_authenticated", False) else None,
        )
        audit(user, Action.BACKUP_STORED, serial=serial, created=text, new=True, size=len(content))
    return True
