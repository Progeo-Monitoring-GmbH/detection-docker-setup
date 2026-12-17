"""The device profiles of the LUA Flasher (docs/specs/lua_flasher.md section 4):
a microBOX's device_config.lua (as a JSON tree), an M5Stack's config.py
(text) or the settings of an Rx tester on the ESP32-S3-Touch-LCD-3.49
(kind lcd349, a JSON object: project_id, server_url, server_token, wifi, mode).
The whole configuration is secret (wifi.pwd, portal.pwd, router.pwd,
control.token, server_token) - every version is stored encrypted (FlasherProfileVersion);
the device hash and the project number are read from it and kept in plain
columns to filter and to check the access.

Access: module_flasher_enabled and the location of the project number
(as the manuSensor app checks it: LocationViewSet._find_location); staff and
superusers any project - also one without a location yet. A profile staff
assigned to the user (FlasherAssignment, assignments.py) also without the
location: read it and save it with its project number unchanged - deleting
it still needs the location.

Optimistic locking: PUT carries base_version, the version it is based on -
another one is a 409 with the current state, the server merges nothing."""

import ast
import json
import re

from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone

from progeo.flasher import crypto
from progeo.flasher.common import DB, FlasherError, audit, bad_request, iso, json_object, not_found, t
from progeo.flasher.models import FlasherAssignment, FlasherAudit, FlasherProfile, FlasherProfileVersion

Action = FlasherAudit.Action
KINDS = {choice.value for choice in FlasherProfile.Kind}
MAX_CONTENT_BYTES = 256 * 1024
CONFLICT = t("Das Profil wurde inzwischen geändert.", "The profile has been changed in the meantime.")

# Kinds whose content is the JSON object "config" (the M5's is the text "config_py").
JSON_KINDS = {"lua", "lcd349"}

# The Rx tester (repo ESP32S3_LCD349_Rx, src/uplink.cpp): at most 5 Wi-Fi networks; mode as its "mode" command.
LCD349_MAX_WIFI = 5
LCD349_MODES = ("werk", "baustelle")

# The M5's config.py (helper/device_provisioning._m5_config_entries).
M5_PROJECT_NAMES = ("PLATFORM_PROJECT_ID", "PROJECT_ID")
M5_HASH_NAMES = ("PLATFORM_DEVICE_HASH", "DEVICE_HASH")


def normalize_project(value):
    """The project number as text ("07011" and 7011 are "7011"), None if empty."""
    if value is None or isinstance(value, bool | dict | list):
        return None
    text = str(value).strip()
    if not text:
        return None
    return str(int(text)) if text.isdigit() else text[:32]


def _m5_value(text, names):
    """The value assigned to the first of `names` in a config.py (a Python
    literal - the comment behind it ignored), None if none."""
    for name in names:
        for line in text.splitlines():
            match = re.match(rf"^\s*{name}\s*=(.*)$", line)
            if not match:
                continue
            source = match.group(1).strip()
            # Cut a trailing comment: try the longest literal first.
            candidates = [source] + [source[:index].strip() for index in
                                     reversed([i for i, char in enumerate(source) if char == "#"])]
            for candidate in candidates:
                try:
                    value = ast.literal_eval(candidate)
                except (ValueError, SyntaxError):
                    continue
                if isinstance(value, str | int) and not isinstance(value, bool):
                    return str(value)
    return None


def identity(kind, config, config_py):
    """(device_hash, project_id) read from the configuration."""
    if kind == "lua":
        device = config.get("device") if isinstance(config.get("device"), dict) else {}
        device_hash, project = device.get("device_hash"), device.get("project_id")
    elif kind == "lcd349":
        # Not bound to one device: the same settings may go to several testers.
        device_hash, project = None, config.get("project_id")
    else:
        device_hash, project = _m5_value(config_py, M5_HASH_NAMES), _m5_value(config_py, M5_PROJECT_NAMES)
    device_hash = str(device_hash).strip()[:64] if isinstance(device_hash, str | int) and str(device_hash).strip() \
        else None
    return device_hash, normalize_project(project)


def _check_lcd349(config):
    """The shape of an Rx tester's settings. The app checks the values in
    detail (e.g. what fits on the tester's serial line)."""
    for key in ("server_url", "server_token"):
        if not isinstance(config.get(key, ""), str):
            raise bad_request(t(f"{key}: Text erwartet.", f"{key}: text expected."))
    wifi = config.get("wifi", [])
    if not isinstance(wifi, list) or len(wifi) > LCD349_MAX_WIFI:
        raise bad_request(t(f"wifi: Liste mit höchstens {LCD349_MAX_WIFI} WLANs erwartet.",
                            f"wifi: list of at most {LCD349_MAX_WIFI} networks expected."))
    for network in wifi:
        if not isinstance(network, dict) or not isinstance(network.get("ssid"), str) \
                or not network["ssid"].strip() or not isinstance(network.get("pwd", ""), str):
            raise bad_request(t("wifi: je WLAN ssid und pwd als Text erwartet.",
                                "wifi: ssid and pwd as text expected for each network."))
    if config.get("mode") not in (None, *LCD349_MODES):
        raise bad_request(t("mode: \"werk\" oder \"baustelle\" erwartet.", "mode: \"werk\" or \"baustelle\" expected."))


def _clean(data):
    """The content of a PUT body: kind, name, board_read_at, content
    ({"config", "config_py"}), device_hash, project_id - and base_version."""
    json_object(data, t("Profil", "Profile"))
    kind = data.get("kind")
    if kind not in KINDS:
        raise bad_request(t("kind: \"lua\", \"m5\" oder \"lcd349\" erwartet.",
                            "kind: \"lua\", \"m5\" or \"lcd349\" expected."))
    name = data.get("name")
    if not isinstance(name, str) or not name.strip() or len(name) > 255:
        raise bad_request(t("name fehlt oder ist zu lang.", "name is missing or too long."))
    config, config_py = data.get("config"), data.get("config_py")
    if kind in JSON_KINDS:
        if not isinstance(config, dict):
            raise bad_request(t("config: JSON-Objekt erwartet (LUA-Profil).", "config: JSON object expected (LUA profile).")
                              if kind == "lua" else
                              t("config: JSON-Objekt erwartet (LCD-3.49-Profil).",
                                "config: JSON object expected (LCD 3.49 profile)."))
        if kind == "lcd349":
            _check_lcd349(config)
        config_py = None
    else:
        if not isinstance(config_py, str) or not config_py.strip():
            raise bad_request(t("config_py: Text erwartet (M5-Profil).", "config_py: text expected (M5 profile)."))
        config = None
    content = {"config": config, "config_py": config_py}
    if len(json.dumps(content, ensure_ascii=False).encode()) > MAX_CONTENT_BYTES:
        raise bad_request(t("Konfiguration zu groß.", "Configuration too large."))
    board_read_at = data.get("board_read_at")
    if isinstance(board_read_at, dict | list):
        raise bad_request(t("board_read_at: einzelner Wert erwartet.", "board_read_at: single value expected."))
    base_version = data.get("base_version") or 0
    if isinstance(base_version, bool) or not isinstance(base_version, int) or base_version < 0:
        raise bad_request(t("base_version: ganze Zahl erwartet.", "base_version: whole number expected."))
    device_hash, project_id = identity(kind, config, config_py)
    if project_id is None:
        where = {"lua": "device.project_id", "lcd349": "project_id"}.get(kind, "PLATFORM_PROJECT_ID")
        raise bad_request(t(f"Projektnummer fehlt in der Konfiguration ({where}).",
                                f"Project number missing in the configuration ({where})."))
    return {
        "kind": kind, "name": name, "board_read_at": board_read_at, "content": content,
        "device_hash": device_hash, "project_id": project_id,
    }, base_version


# ---------------------------------------------------------------------------- access

def _privileged(user):
    return getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)


def allowed_projects(request, project_ids):
    """The project numbers of `project_ids` whose location the user may open."""
    from progeo.v1.viewsets.locations_viewset import LocationViewSet

    project_ids = {project for project in project_ids if project}
    if _privileged(request.user):
        return project_ids
    numbers = {int(project) for project in project_ids if project.isdigit()}
    if not numbers:
        return set()
    return {str(number) for number in LocationViewSet._find_project_locations(request, numbers)}


def check_access(request, project_id):
    if project_id not in allowed_projects(request, {project_id}):
        raise FlasherError(403, t(f"Kein Zugriff auf den Standort von Projekt {project_id}.",
                                f"No access to the location of project {project_id}."))


def assigned_ids(user, ids):
    """The ids of `ids` whose profile staff assigned to `user`."""
    if not getattr(user, "is_authenticated", False) or not ids:
        return set()
    return set(FlasherAssignment.objects.using(DB).filter(user=user, profile_id__in=ids)
               .values_list("profile_id", flat=True))


def check_profile_access(request, profile):
    """Access to a stored profile: assigned to the user, or its location."""
    if profile.id not in assigned_ids(request.user, [profile.id]):
        check_access(request, profile.project_id)


# ---------------------------------------------------------------------------- answers

def deleted_answer(profile):
    return {"id": str(profile.id), "deleted": True, "version": profile.version}


def answer(profile, row):
    """The profile as the app reads it - crypto.Unreadable if its content
    cannot be decrypted (never handed out as empty)."""
    content = crypto.decrypt_json(row.content)
    return {
        "id": str(profile.id),
        "kind": profile.kind,
        "name": profile.name,
        "device_hash": profile.device_hash,
        "project_id": profile.project_id,
        "config": content.get("config"),
        "config_py": content.get("config_py"),
        "board_read_at": profile.board_read_at,
        "version": profile.version,
        "updated_at": iso(profile.updated_at),
        "updated_by": profile.updated_by.username if profile.updated_by else None,
    }


def _current_row(profile):
    return FlasherProfileVersion.objects.using(DB).get(profile=profile, version=profile.version)


def _profiles():
    return FlasherProfile.objects.using(DB).select_related("updated_by")


# ---------------------------------------------------------------------------- reads

def list_profiles(request, project=None, changed_since=None):
    """GET profiles/: the profiles of the projects the user may open and
    those assigned to the user; with changed_since also the deleted ones
    (as stubs)."""
    rows = _profiles().order_by("updated_at")
    if project:
        rows = rows.filter(project_id=normalize_project(project))
    if changed_since is not None:
        rows = rows.filter(updated_at__gte=changed_since)
    else:
        rows = rows.filter(deleted_at__isnull=True)
    rows = list(rows)
    allowed = allowed_projects(request, {profile.project_id for profile in rows})
    assigned = assigned_ids(request.user, [profile.id for profile in rows if profile.project_id not in allowed])
    visible = [profile for profile in rows if profile.project_id in allowed or profile.id in assigned]
    current = {
        row.profile_id: row for row in FlasherProfileVersion.objects.using(DB).filter(
            profile_id__in=[profile.id for profile in visible if profile.deleted_at is None],
            version=F("profile__version"),
        )
    }
    answers = [deleted_answer(profile) if profile.deleted_at else answer(profile, current[profile.id])
               for profile in visible]
    if answers:
        audit(request.user, Action.PROFILE_READ, ids=[item["id"] for item in answers if not item.get("deleted")])
    return answers


def get_profile(request, profile_id):
    profile = _profiles().filter(pk=profile_id).first()
    if profile is None or profile.deleted_at is not None:
        raise not_found(t("Profil unbekannt.", "Unknown profile."))
    check_profile_access(request, profile)
    result = answer(profile, _current_row(profile))
    audit(request.user, Action.PROFILE_READ, profile_id=profile.id, version=profile.version)
    return result


# ---------------------------------------------------------------------------- writes

def _same(profile, row, cleaned):
    """Whether `cleaned` is the profile's current content (unreadable: no)."""
    if profile.deleted_at is not None:
        return False
    if (profile.kind, profile.name, profile.board_read_at) != \
            (cleaned["kind"], cleaned["name"], cleaned["board_read_at"]):
        return False
    try:
        return crypto.decrypt_json(row.content) == cleaned["content"]
    except crypto.Unreadable:
        return False


def _add_version(profile, cleaned, user, deleted=False, content=None):
    """The next version of `profile` (saved), with `cleaned`'s content."""
    now = timezone.now()
    known = user if getattr(user, "is_authenticated", False) else None
    profile.version += 1
    profile.updated_at = now
    profile.updated_by = known
    profile.deleted_at = now if deleted else None
    if not deleted:
        for field in ("kind", "name", "board_read_at", "device_hash", "project_id"):
            setattr(profile, field, cleaned[field])
    profile.save(using=DB)
    FlasherProfileVersion.objects.using(DB).create(
        profile=profile, version=profile.version, kind=profile.kind, name=profile.name,
        device_hash=profile.device_hash, project_id=profile.project_id, board_read_at=profile.board_read_at,
        content=content if content is not None else crypto.encrypt_json(cleaned["content"]),
        deleted=deleted, created_by=known,
    )
    return profile


def save_profile(request, profile_id, data):
    """PUT profiles/<id>/. Returns the stored profile's answer."""
    cleaned, base_version = _clean(data)
    user = request.user
    # An assigned profile may be saved without the location - but only with
    # its project number unchanged (it can't be moved to a foreign project).
    assigned = profile_id in assigned_ids(user, [profile_id])
    if not assigned:
        check_access(request, cleaned["project_id"])
    try:
        with transaction.atomic(using=DB):
            profile = _profiles().select_for_update(of=("self",)).filter(pk=profile_id).first()
            if profile is None:
                profile = FlasherProfile(id=profile_id, version=0, updated_at=timezone.now())
                _add_version(profile, cleaned, user)
                audit(user, Action.PROFILE_SAVED, profile_id=profile.id, version=profile.version, new=True)
                return answer(profile, _current_row(profile))
            if assigned:
                if cleaned["project_id"] != profile.project_id:
                    check_access(request, cleaned["project_id"])
            else:
                # Also the project it belongs to now - no taking over a foreign profile.
                check_access(request, profile.project_id)
            row = _current_row(profile)
            if _same(profile, row, cleaned):
                # A repeat (the answer got lost): no new version.
                audit(user, Action.PROFILE_SAVED, profile_id=profile.id, version=profile.version, new=False)
                return answer(profile, row)
            if base_version != profile.version:
                current = deleted_answer(profile) if profile.deleted_at else answer(profile, row)
                raise FlasherError(409, CONFLICT, current=current)
            _add_version(profile, cleaned, user)
            audit(user, Action.PROFILE_SAVED, profile_id=profile.id, version=profile.version, new=False)
            return answer(profile, _current_row(profile))
    except IntegrityError:
        # Created at the same moment by another request: the app tries again
        # (5xx) and then gets the 200 of a repeat or the 409.
        raise FlasherError(503, t("Das Profil wird gerade gespeichert, bitte erneut versuchen.",
                                  "The profile is being saved right now, please try again.")) from None


def delete_profile(request, profile_id):
    """DELETE profiles/<id>/: a deletion mark (a version too), the versions stay."""
    with transaction.atomic(using=DB):
        profile = _profiles().select_for_update(of=("self",)).filter(pk=profile_id).first()
        if profile is None:
            raise not_found(t("Profil unbekannt.", "Unknown profile."))
        check_access(request, profile.project_id)
        if profile.deleted_at is None:
            row = _current_row(profile)
            _add_version(profile, None, request.user, deleted=True, content=row.content)
            audit(request.user, Action.PROFILE_DELETED, profile_id=profile.id, version=profile.version)
    return {"deleted": True}
