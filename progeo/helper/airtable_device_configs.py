"""The confirmed config of every new device in Airtable: a JSON file in the
documents table (AIRTABLE_DOCUMENTS_TABLE), Dokumententyp
AIRTABLE_DEVICE_CONFIG_TYPE, linked to its project through the project's
"Dokumente" field (the field helper/airtable_documents.py reads).

Complete on purpose (decided 2026-12-03): with the Wi-Fi and router passwords
and the device token - anyone with access to the base can read them.

provision/confirm queues the upload (tasks.store_device_config_in_airtable): Airtable
being slow or down never stops a device from being created, the task tries
again. The config travels to the task encrypted (seal) - Celery's queue and
its failure logs never see the passwords. Idempotent by the file name: a
retry finds the record it created before (the file name is the device hash).
manage.py upload_device_configs uploads the configs of devices confirmed
before (from their LUA Flasher profiles)."""

import json

import requests
from django.conf import settings
from django.core.cache import cache
from django.utils import timezone

from progeo.flasher import crypto
from progeo.helper import device_provisioning as provisioning
from progeo.helper.airtable import AirtableHelper
from progeo.helper.airtable_documents import ATTACHMENT_FIELD, DOCUMENTS_FIELD, TIMEOUT, _documents_table
from progeo.helper.basics import wlog

# One upload at a time links a document to a project: the link field is
# written whole (read, add, write).
LOCK_SECONDS = 60
# How long the provisioning page can ask how the upload went (status()).
STATUS_SECONDS = 2 * 24 * 3600
# The states of an upload: still to come, and final.
QUEUED, RETRYING = "queued", "retrying"
DONE, FAILED, SKIPPED = "done", "failed", "skipped"


class NotUploadable(Exception):
    """Trying again does not help: Airtable not configured, no such project.
    `code` names it for the page (describe)."""

    def __init__(self, message, code):
        super().__init__(message)
        self.code = code


class ProjectBusy(Exception):
    """Another upload is linking a document to this project right now."""


# ---------------------------------------------------------------------------- status

def _status_key(device_hash) -> str:
    return f"airtable-device-config-status:{device_hash}"


def status(device_hash) -> dict | None:
    """How the upload of the device's config went (None: none known):
    {"state", "at", "location", ...} - "attempt"/"max_attempts" while retrying,
    "record_id" when done, "error" when retrying, failed or skipped."""
    return cache.get(_status_key(device_hash))


def set_status(device_hash, state, **detail):
    """The upload's new state; the location (for the access check) is kept."""
    previous = status(device_hash) or {}
    cache.set(_status_key(device_hash), {
        "location": previous.get("location"), **detail,
        "state": state, "at": timezone.now().isoformat(timespec="seconds"),
    }, STATUS_SECONDS)


def describe(exc) -> dict:
    """What went wrong, for the page (it words it in its language) - a code,
    never URLs or keys: {"error": "unreachable" | "http" (+ "http_status") |
    "no_project" | "not_configured" | "other" (+ "detail": the exception's type)}."""
    if isinstance(exc, requests.HTTPError) and exc.response is not None:
        return {"error": "http", "http_status": exc.response.status_code}
    if isinstance(exc, requests.Timeout | requests.ConnectionError | ConnectionError | TimeoutError):
        return {"error": "unreachable"}
    if isinstance(exc, NotUploadable):
        return {"error": exc.code}
    return {"error": "other", "detail": type(exc).__name__}


def enabled() -> bool:
    """Confirmed configs go to Airtable: switched on and Airtable configured."""
    return bool(getattr(settings, "AIRTABLE_DEVICE_CONFIGS", False)) and AirtableHelper().configured


def document_type() -> str:
    return getattr(settings, "AIRTABLE_DEVICE_CONFIG_TYPE", "") or "Gerätekonfiguration"


def filename(device_hash) -> str:
    return f"{device_hash}_config.json"


def config_document(plan, confirmed_at, confirmed_by) -> dict:
    """The JSON of the confirmed config: the device, who confirmed it when,
    and the config - Lua as its table (render_config as data), the M5's as
    its config.py."""
    m5 = plan.get("config_format") == "m5"
    config = {"config_py": provisioning.render_m5_config(plan)} if m5 else {"config": provisioning.config_table(plan)}
    return {
        "device_hash": plan["device_hash"],
        "project_id": plan["project_id"],
        "model": provisioning.plan_model(plan),
        "config_format": "m5" if m5 else "lua",
        "confirmed_at": confirmed_at.isoformat(timespec="seconds") if confirmed_at else None,
        "confirmed_by": confirmed_by,
        "source": "provision/confirm",
        **config,
    }


def profile_document(profile, confirmed_at, confirmed_by) -> dict:
    """The JSON of a config confirmed before the upload existed, from the
    device's LUA Flasher profile (`profile`: profiles.answer). A profile of
    create_device_profiles has no passwords (the server never kept them)."""
    m5 = profile["kind"] == "m5"
    config = profile.get("config") or {}
    return {
        "device_hash": profile["device_hash"],
        "project_id": int(profile["project_id"]) if str(profile["project_id"]).isdigit() else profile["project_id"],
        "model": None if m5 else (config.get("device") or {}).get("model"),
        "config_format": "m5" if m5 else "lua",
        "confirmed_at": confirmed_at.isoformat(timespec="seconds") if confirmed_at else None,
        "confirmed_by": confirmed_by,
        "source": f"LUA Flasher profile {profile['id']} v{profile['version']}",
        **({"config_py": profile["config_py"]} if m5 else {"config": config}),
    }


def seal(document) -> str:
    """The document encrypted (FLASHER_ENCRYPTION_KEY / SECRET_KEY) - for the task's arguments."""
    return crypto.encrypt_json(document)


def unseal(sealed) -> dict:
    return crypto.decrypt_json(sealed)


def _quoted(text) -> str:
    """A string literal of an Airtable formula."""
    return "'" + str(text).replace("\\", "\\\\").replace("'", "\\'") + "'"


def _project(helper, project_id):
    formula = f"{{Projektnummer}}&''='{int(project_id)}'"
    records = helper.table().all(formula=formula, fields=[DOCUMENTS_FIELD], max_records=2)
    if not records:
        raise NotUploadable(f"No Airtable project with Projektnummer {project_id}", "no_project")
    if len(records) > 1:
        wlog(f"[airtable] several projects with Projektnummer {project_id} - the config goes to "
             f"{records[0]['id']}")
    return records[0]


def _link(helper, project_record_id, document_id):
    """Adds the document to the project's documents (kept: the ones it has)."""
    key = f"airtable-device-config-link:{project_record_id}"
    if not cache.add(key, 1, LOCK_SECONDS):
        raise ProjectBusy(project_record_id)
    try:
        current = helper.table().get(project_record_id).get("fields", {}).get(DOCUMENTS_FIELD) or []
        if document_id not in current:
            helper.table().update(project_record_id, {DOCUMENTS_FIELD: [*current, document_id]})
    finally:
        cache.delete(key)


def upload(document) -> str:
    """Stores `document` as a JSON file in the documents table, linked to its
    project. Returns the document's record id. NotUploadable / ProjectBusy -
    other errors (network, Airtable) are passed on: the task tries again."""
    helper = AirtableHelper(timeout=TIMEOUT)
    if not helper.configured:
        raise NotUploadable("Airtable is not configured (AIRTABLE_API_KEY / AIRTABLE_BASE_ID)", "not_configured")
    project = _project(helper, document["project_id"])
    documents = _documents_table(helper)
    name = filename(document["device_hash"])
    record = documents.first(
        formula=f"AND({{Name}}={_quoted(name)}, {{Dokumententyp}}={_quoted(document_type())})",
        fields=["Name", ATTACHMENT_FIELD],
    )
    if record is None:
        record = documents.create({"Name": name, "Dokumententyp": document_type()}, typecast=True)
    if not record.get("fields", {}).get(ATTACHMENT_FIELD):
        content = json.dumps(document, ensure_ascii=False, indent=2).encode()
        documents.upload_attachment(record["id"], ATTACHMENT_FIELD, name, content, "application/json")
    _link(helper, project["id"], record["id"])
    return record["id"]


def queue(plan, confirmed_at, confirmed_by) -> bool:
    """Queues the upload of a just confirmed config (when enabled). Never
    raises: the device exists either way - a failure is logged."""
    if not enabled():
        return False
    from progeo.tasks import store_device_config_in_airtable

    device_hash = plan["device_hash"]
    set_status(device_hash, QUEUED, location=plan.get("location"))
    try:
        store_device_config_in_airtable.delay(seal(config_document(plan, confirmed_at, confirmed_by)))
    except Exception as exc:  # noqa: BLE001 - the broker being down must not fail the confirmation
        wlog(f"[airtable] config of {device_hash} not queued: {exc!r} - "
             "manage.py upload_device_configs uploads it later")
        set_status(device_hash, FAILED, error="not_queued")
        return False
    return True
