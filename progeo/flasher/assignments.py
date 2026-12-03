"""Assignments of the LUA Flasher (docs/specs/lua_flasher.md section 5): staff hand
single profiles and routers to single users (/staff/flasher/ in the portal),
the user's app loads them on its own (GET assigned/).

What an assignment gives the user:
- a profile: read it (also in GET profiles/ and GET profiles/<id>/) and save
  it with its project number unchanged - also outside the user's locations;
  deleting still needs the location (profiles.delete_profile);
- a router: the record in GET assigned/, with the newest credentials only
  when the assignment says so (include_credentials) or the user holds
  module_routers_credentials - then GET routers/<serial>/ has them too.

GET assigned/ needs no module permission: the assignment is the grant (a
user without module_flasher_enabled loads what staff gave him, but can't
upload anything). Staff (is_staff or is_superuser) manage the assignments."""

import uuid

from django.contrib.auth.models import Permission, User
from django.db import transaction
from django.db.models import F, Q

from progeo.decorator import has_module_permissions
from progeo.flasher import profiles, routers
from progeo.flasher.common import DB, FlasherError, audit, bad_request, iso, json_object, not_found, t
from progeo.flasher.models import (
    FlasherAssignment,
    FlasherAudit,
    FlasherProfile,
    FlasherProfileVersion,
    RouterCredentials,
    RouterRecord,
)

Action = FlasherAudit.Action
MODULE_PERMISSION = "module_flasher_enabled"
CREDENTIALS_PERMISSION = "module_routers_credentials"
# Per request - a staff member picks them in a table, not by the thousand.
MAX_TARGETS = 500


def is_staff_admin(user):
    """Staff or superuser - the two roles stay apart elsewhere, here both
    manage (as the werk staff pages)."""
    return bool(getattr(user, "is_staff", False) or getattr(user, "is_superuser", False))


def check_staff(user):
    if not is_staff_admin(user):
        raise FlasherError(403, t("Nur für Mitarbeiter.", "Staff only."))


# ---------------------------------------------------------------------------- the user's app

def _assignments_of(user):
    return FlasherAssignment.objects.using(DB).filter(user=user)


def assigned_for(request):
    """GET assigned/: what staff assigned to the user - the profiles (not
    deleted) as GET profiles/<id>/ answers them, the routers as GET
    routers/<serial>/ (credentials as described above). Each with
    `assigned_at`. Every handed-out profile and credentials version is
    audited."""
    user = request.user
    rows = list(_assignments_of(user).select_related("profile__updated_by", "router"))

    profile_rows = [row for row in rows if row.profile_id and row.profile.deleted_at is None]
    current = {
        version.profile_id: version for version in FlasherProfileVersion.objects.using(DB).filter(
            profile_id__in=[row.profile_id for row in profile_rows], version=F("profile__version"),
        )
    }
    assigned_profiles = [
        {**profiles.answer(row.profile, current[row.profile_id]), "assigned_at": iso(row.assigned_at)}
        for row in sorted(profile_rows, key=lambda row: row.profile.name.lower())
    ]
    if assigned_profiles:
        audit(user, Action.PROFILE_READ, ids=[item["id"] for item in assigned_profiles], assigned=True)

    may_read_credentials = has_module_permissions(user, CREDENTIALS_PERMISSION)
    assigned_routers = []
    for row in sorted((row for row in rows if row.router_id), key=lambda row: row.router.serial):
        record = routers.record_answer(row.router)
        if row.include_credentials or may_read_credentials:
            latest = routers.latest_credentials(row.router)
            if latest is not None:
                version, record["credentials"] = latest
                audit(user, Action.CREDENTIALS_READ, serial=row.router.serial, version=version, assigned=True)
        record["assigned_at"] = iso(row.assigned_at)
        assigned_routers.append(record)

    return {"profiles": assigned_profiles, "routers": assigned_routers}


# ---------------------------------------------------------------------------- staff: overview

def holders(code):
    """The ids of the users holding module permission `code` (directly or by a group)."""
    permission = Permission.objects.using(DB).filter(content_type__app_label="progeo", codename=code)
    return set(User.objects.using(DB).filter(
        Q(user_permissions__in=permission) | Q(groups__permissions__in=permission)
    ).values_list("id", flat=True))


def assignment_answer(row):
    profile, router = row.profile, row.router
    return {
        "id": row.id,
        "user": row.user_id,
        "username": row.user.username,
        "kind": "profile" if row.profile_id else "router",
        "profile_id": str(profile.id) if profile else None,
        "profile_name": profile.name if profile else None,
        "profile_kind": profile.kind if profile else None,
        "project_id": profile.project_id if profile else None,
        "profile_deleted": bool(profile and profile.deleted_at),
        "serial": router.serial if router else None,
        "router_model": router.model if router else None,
        "include_credentials": row.include_credentials if router else False,
        "assigned_at": iso(row.assigned_at),
        "assigned_by": row.assigned_by.username if row.assigned_by else None,
    }


def _assignment_rows():
    return FlasherAssignment.objects.using(DB).select_related("user", "profile", "router", "assigned_by")


def overview(request):
    """GET assignments/: everything /staff/flasher/ shows - the assignments,
    the users to pick (with what they hold), the profiles (without their
    content - no secret leaves here) and the routers."""
    check_staff(request.user)
    flasher, credentials = holders(MODULE_PERMISSION), holders(CREDENTIALS_PERMISSION)
    users = [
        {
            "id": user.id, "username": user.username, "name": user.get_full_name(), "email": user.email,
            "staff": user.is_staff, "superuser": user.is_superuser,
            "flasher": user.id in flasher, "credentials": user.id in credentials,
        }
        for user in User.objects.using(DB).filter(is_active=True).order_by("username")
    ]
    profile_list = [
        {
            "id": str(profile.id), "name": profile.name, "kind": profile.kind,
            "project_id": profile.project_id, "device_hash": profile.device_hash,
            "version": profile.version, "updated_at": iso(profile.updated_at),
        }
        for profile in FlasherProfile.objects.using(DB).filter(deleted_at__isnull=True).order_by("name")
    ]
    with_credentials = set(RouterCredentials.objects.using(DB).values_list("router_id", flat=True).distinct())
    router_list = [
        {
            "serial": record.serial, "model": record.model,
            "ssid": record.access.get("ssid") if isinstance(record.access, dict) else None,
            "note": record.note, "last_seen": record.last_seen,
            "has_credentials": record.id in with_credentials,
        }
        for record in RouterRecord.objects.using(DB).order_by("serial")
    ]
    return {
        "assignments": [assignment_answer(row) for row in _assignment_rows()],
        "users": users,
        "profiles": profile_list,
        "routers": router_list,
    }


# ---------------------------------------------------------------------------- staff: assign, remove

def _id_list(data, key):
    values = data.get(key) or []
    if not isinstance(values, list) or any(isinstance(value, dict | list | bool) for value in values):
        raise bad_request(t(f"{key}: Liste erwartet.", f"{key}: list expected."))
    return [str(value) for value in values]


def _target_user(data):
    user_id = data.get("user")
    if isinstance(user_id, bool) or not isinstance(user_id, int):
        raise bad_request(t("user: Nutzer-ID erwartet.", "user: user ID expected."))
    user = User.objects.using(DB).filter(pk=user_id, is_active=True).first()
    if user is None:
        raise not_found(t("Nutzer unbekannt.", "Unknown user."))
    return user


def _profiles_by_id(ids):
    try:
        keys = {uuid.UUID(value) for value in ids}
    except ValueError:
        raise bad_request(t("profiles: ungültige Profil-ID.", "profiles: invalid profile ID.")) from None
    found = {profile.id: profile for profile in
             FlasherProfile.objects.using(DB).filter(pk__in=keys, deleted_at__isnull=True)}
    if len(found) != len(keys):
        raise not_found(t("Profil unbekannt oder gelöscht.", "Profile unknown or deleted."))
    return list(found.values())


def _routers_by_serial(serials):
    found = {record.serial: record for record in RouterRecord.objects.using(DB).filter(serial__in=set(serials))}
    missing = sorted(set(serials) - set(found))
    if missing:
        listed = ", ".join(missing[:5])
        raise not_found(t(f"Router unbekannt: {listed}.", f"Unknown router: {listed}."))
    return list(found.values())


def assign(request, data):
    """POST assignments/ {"user", "profiles": [ids], "routers": [serials],
    "include_credentials"}: assigns them - one already assigned stays (a
    router's include_credentials is set to the one sent). All or nothing.
    Returns the user's assignments."""
    check_staff(request.user)
    json_object(data)
    target = _target_user(data)
    profile_ids, serials = _id_list(data, "profiles"), _id_list(data, "routers")
    if not profile_ids and not serials:
        raise bad_request(t("Nichts ausgewählt.", "Nothing selected."))
    if len(profile_ids) + len(serials) > MAX_TARGETS:
        raise bad_request(t(f"Höchstens {MAX_TARGETS} auf einmal.", f"At most {MAX_TARGETS} at once."))
    include_credentials = data.get("include_credentials", False)
    if not isinstance(include_credentials, bool):
        raise bad_request(t("include_credentials: true oder false erwartet.", "include_credentials: true or false expected."))
    staff = request.user

    with transaction.atomic(using=DB):
        for profile in _profiles_by_id(profile_ids):
            _row, new = FlasherAssignment.objects.using(DB).get_or_create(
                user=target, profile=profile, defaults={"assigned_by": staff})
            if new:
                audit(staff, Action.ASSIGNMENT_ADDED, profile_id=profile.id, for_user=target.username)
        for record in _routers_by_serial(serials):
            row, new = FlasherAssignment.objects.using(DB).get_or_create(
                user=target, router=record,
                defaults={"assigned_by": staff, "include_credentials": include_credentials})
            if not new and row.include_credentials != include_credentials:
                row.include_credentials = include_credentials
                row.save(using=DB, update_fields=["include_credentials"])
                new = True
            if new:
                audit(staff, Action.ASSIGNMENT_ADDED, serial=record.serial, for_user=target.username,
                      include_credentials=include_credentials)
    return {"assignments": [assignment_answer(row) for row in _assignment_rows().filter(user=target)]}


def remove(request, data):
    """POST assignments/remove/ {"ids": [...]}: removes them (unknown ids are
    ignored - a second click). Returns how many were removed."""
    check_staff(request.user)
    json_object(data)
    ids = data.get("ids")
    if not isinstance(ids, list) or not ids or any(isinstance(value, bool) or not isinstance(value, int)
                                                   for value in ids):
        raise bad_request(t("ids: Liste von Zuweisungs-IDs erwartet.", "ids: list of assignment IDs expected."))
    with transaction.atomic(using=DB):
        rows = list(_assignment_rows().select_for_update(of=("self",)).filter(pk__in=ids))
        for row in rows:
            audit(request.user, Action.ASSIGNMENT_REMOVED, serial=row.router.serial if row.router_id else None,
                  profile_id=row.profile_id, for_user=row.user.username)
        FlasherAssignment.objects.using(DB).filter(pk__in=[row.pk for row in rows]).delete()
    return {"deleted": len(rows)}
