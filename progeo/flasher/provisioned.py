"""Profiles of devices created on the provisioning page (DeviceViewSet
provision/confirm) and, afterwards, by the command create_device_profiles:
the device's config as a profile of the LUA Flasher app, assigned to the
user who created the device (and to whom staff pick) - the app loads it
with GET assigned/ like every assigned profile."""

import uuid

from django.contrib.auth.models import User
from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from progeo.flasher.assignments import MODULE_PERMISSION, holders
from progeo.flasher.common import DB, audit
from progeo.flasher.models import FlasherAssignment, FlasherAudit, FlasherProfile
from progeo.flasher.profiles import _add_version, identity
from progeo.helper.device_provisioning import config_table, render_m5_qr_payload

Action = FlasherAudit.Action


def app_users():
    """Whom staff can give a new device's profile: the active users with the
    app's module permission, and staff (they need none)."""
    rows = User.objects.using(DB).filter(
        Q(id__in=holders(MODULE_PERMISSION)) | Q(is_staff=True) | Q(is_superuser=True), is_active=True,
    ).order_by("username")
    return [{"id": user.id, "username": user.username, "name": user.get_full_name()} for user in rows]


def active_users(ids):
    """The active users of `ids`, in that order (ValueError: one is unknown)."""
    if not isinstance(ids, list) or any(isinstance(value, bool) or not isinstance(value, int) for value in ids):
        raise ValueError("assign_to: list of user ids expected")
    found = {user.id: user for user in User.objects.using(DB).filter(pk__in=ids, is_active=True)}
    missing = [value for value in ids if value not in found]
    if missing:
        raise ValueError(f"assign_to: unknown user {missing[0]}")
    return [found[value] for value in dict.fromkeys(ids)]


def profile_content(plan):
    """(kind, content) of the plan's config as the app stores it: the Lua
    config as JSON, the M5's as the text of its config QR code (the format
    the app reads, render_m5_qr_payload)."""
    if plan.get("config_format") == "m5":
        return FlasherProfile.Kind.M5, {"config": None, "config_py": render_m5_qr_payload(plan)}
    return FlasherProfile.Kind.LUA, {"config": config_table(plan), "config_py": None}


def has_profile(device_hash, project_id):
    """A (not deleted) profile of that device exists."""
    return FlasherProfile.objects.using(DB).filter(
        device_hash=device_hash, project_id=str(project_id), deleted_at__isnull=True,
    ).exists()


def store_device_profile(plan, by=None, assign_to=(), source="provision"):
    """A new profile (named after the device) with the plan's config, assigned
    to `by` (if logged in) and to `assign_to`. Returns (profile, users)."""
    kind, content = profile_content(plan)
    device_hash, project_id = identity(kind, content["config"], content["config_py"])
    cleaned = {"kind": kind, "name": plan["device_hash"], "board_read_at": None, "content": content,
               "device_hash": device_hash, "project_id": project_id}
    known = by if getattr(by, "is_authenticated", False) else None
    users = list({user.id: user for user in ([known] if known else []) + list(assign_to)}.values())
    with transaction.atomic(using=DB):
        profile = FlasherProfile(id=uuid.uuid4(), version=0, updated_at=timezone.now())
        _add_version(profile, cleaned, known)
        audit(known, Action.PROFILE_SAVED, profile_id=profile.id, version=profile.version, new=True, source=source)
        for user in users:
            FlasherAssignment.objects.using(DB).create(user=user, profile=profile, assigned_by=known)
            audit(known, Action.ASSIGNMENT_ADDED, profile_id=profile.id, for_user=user.username, source=source)
    return profile, users


def profile_answer(profile, users):
    """What the provisioning page shows of the new profile."""
    return {"id": str(profile.id), "name": profile.name, "assigned_to": [user.username for user in users]}
