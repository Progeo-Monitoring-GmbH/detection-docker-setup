"""The measuring modules on site: a QR code per module that logs its user in
and reserves the module for them, and who uses which module right now.

QR code (ModuleLoginCode): staff make it on /staff/messmodule/ for a user and a
module (create_code) and print it onto the module. It holds the URL
/manusensor/qr/#<token> - in the fragment, which the browser never sends: a
reusable token stays out of every access log. The page POSTs the token
(ModuleLoginView) and gets the user's JWT pair and the module, reserved for them. The code is reusable
(a sticker), so it is held tight: only the SHA-256 of the token is stored,
the token is shown once, a new code for the module revokes the old one, and
staff can revoke it. A photo of the sticker is enough to log in - so only
for accounts with the manuSensor permission that are neither staff nor
superusers nor have 2FA (code_problem), checked again at every login.

Reservation (ModuleReservation): one module per user, one user per module.
Set by the QR login or when /manusensor/ connects to a module (reserve),
kept alive by the open page every HEARTBEAT (seen_at), given back on
"Trennen" (release) - stale after RESERVATION_TTL without the page (phone
locked, page closed). Another user who connects to a held module hears who
holds it (409 modul_belegt) and may take it over (take_over: whoever has the
module in their hands); the page that lost it learns it from its next
heartbeat, at once through the socket (live.module_changed).
"""

import datetime

from django.db import IntegrityError, transaction
from django.utils import timezone

from progeo.helper.basics import ilog
from progeo.helper.login_links import hash_token, new_token
from progeo.werk import live, modules
from progeo.werk.common import DB, ManuSensorError, iso
from progeo.werk.models import ModuleLoginCode, ModuleReservation

# The module IDs (the inventory's): imported from here by the views.
from progeo.werk.modules import device_id_or_422, normalize_device_id  # noqa: F401

PERMISSION = "module_manusensor_enabled"
RESERVATION_TTL = datetime.timedelta(minutes=10)
# How often the page renews its reservation (frontend useModuleReservation.ts).
HEARTBEAT = datetime.timedelta(minutes=1)


# ---------------------------------------------------------------------------- QR codes

def code_problem(user):
    """Why `user` may not log in by a module's QR code - None if they may."""
    from progeo.decorator import has_module_permissions
    from progeo.helper import two_factor
    from progeo.helper.access_requests import is_pending_user

    if user is None or not user.is_active or is_pending_user(user):
        return "inaktiv"
    if user.is_staff or user.is_superuser:
        # A photo of a sticker must not be enough to log in as an administrator.
        return "mitarbeiter"
    if two_factor.is_enabled(user):
        # The sticker would skip the second factor.
        return "zwei_faktor"
    if not has_module_permissions(user, PERMISSION):
        return "keine_berechtigung"
    return None


CODE_PROBLEMS = {
    "inaktiv": "Das Konto ist nicht aktiv.",
    "mitarbeiter": "Nicht für Mitarbeiter- oder Administrator-Konten.",
    "zwei_faktor": "Nicht für Konten mit Zwei-Faktor-Anmeldung.",
    "keine_berechtigung": "Das Konto hat keine Berechtigung für die Kontrollmessung.",
}


def qr_url(token):
    from progeo.helper.emailhelper import portal_url

    return portal_url(f"/manusensor/qr/#{token}")


def create_code(user, device_id, created_by=None, label=""):
    """A new QR code of `device_id` for `user` - (code, token); the module's
    active code so far is revoked. 422 if `user` may not have one."""
    problem = code_problem(user)
    if problem:
        raise ManuSensorError(422, f"benutzer_{problem}", CODE_PROBLEMS[problem], "benutzer")
    if modules.is_retired(device_id):
        raise ManuSensorError(422, "modul_ausgemustert", f"Messmodul {device_id} ist ausgemustert.", "modul")
    # A module new to the inventory is registered with its code.
    modules.register(device_id)
    now = timezone.now()
    token = new_token()
    with transaction.atomic(using=DB):
        ModuleLoginCode.objects.using(DB).select_for_update().filter(
            device_id=device_id, revoked_at__isnull=True,
        ).update(revoked_at=now)
        code = ModuleLoginCode.objects.using(DB).create(
            device_id=device_id, user_id=user.pk, token_hash=hash_token(token),
            label=(label or "").strip()[:100], created_by_id=getattr(created_by, "pk", None),
        )
    ilog(f"[module_access] QR code {code.pk} of module {device_id} for user {user.pk}")
    return code, token


def revoke_code(pk):
    """Revokes the code `pk` - False if there is no active one."""
    revoked = ModuleLoginCode.objects.using(DB).filter(pk=pk, revoked_at__isnull=True).update(
        revoked_at=timezone.now(),
    )
    return bool(revoked)


def code_row(code):
    """A code for the staff page (never the token)."""
    from progeo.authentication import login_name

    return {
        "id": code.pk,
        "modul": code.device_id,
        "modul_name": code.device.name,
        "benutzer_id": code.user_id,
        "benutzer": live.display_name(code.user),
        "login": login_name(code.user),
        "bezeichnung": code.label,
        "angelegt_am": iso(code.created_at),
        "angelegt_von": live.display_name(code.created_by),
        "zuletzt_benutzt": iso(code.last_used_at),
        "problem": code_problem(code.user),
    }


def code_rows():
    """The active codes, newest first."""
    codes = (
        ModuleLoginCode.objects.using(DB).filter(revoked_at__isnull=True)
        .select_related("user", "created_by", "device")
    )
    return [code_row(code) for code in codes]


def candidates():
    """Who may get a QR code (the staff page's picker): active accounts with
    the permission, neither staff nor superuser - 2FA is checked on create."""
    from django.contrib.auth.models import User
    from django.db.models import Q

    from progeo.authentication import login_name

    holds = Q(user_permissions__codename=PERMISSION) | Q(groups__permissions__codename=PERMISSION)
    users = (
        User.objects.using(DB).filter(holds, is_active=True, is_staff=False, is_superuser=False)
        .distinct().order_by("last_name", "first_name", "username")
    )
    return [{"id": user.pk, "name": live.display_name(user), "login": login_name(user)} for user in users]


def login(token):
    """The (user, code) of a valid, active QR code token - else None."""
    if not token:
        return None
    code = (
        ModuleLoginCode.objects.using(DB).select_related("user")
        .filter(token_hash=hash_token(token), revoked_at__isnull=True).first()
    )
    if code is None or code_problem(code.user) is not None:
        return None
    code.last_used_at = timezone.now()
    code.save(using=DB, update_fields=["last_used_at"])
    ilog(f"[module_access] QR login of user {code.user_id} with module {code.device_id}")
    return code.user, code


# ---------------------------------------------------------------------------- reservations

def _active(reservation, now):
    return reservation is not None and reservation.seen_at > now - RESERVATION_TTL


def state(device_id, reservation, user, now=None):
    """What the page shows of `device_id`: free, or who holds it since when."""
    now = now or timezone.now()
    if not _active(reservation, now):
        return {"modul": device_id, "frei": True, "eigene": False, "benutzer": None, "seit": None,
                "gueltig_bis": None}
    return {
        "modul": device_id,
        "frei": False,
        "eigene": reservation.user_id == user.pk,
        "benutzer": live.display_name(reservation.user),
        "seit": iso(reservation.reserved_at),
        "gueltig_bis": iso(reservation.seen_at + RESERVATION_TTL),
    }


def status(device_id, user):
    reservation = ModuleReservation.objects.using(DB).select_related("user").filter(device_id=device_id).first()
    return state(device_id, reservation, user)


def taken(device_id, reservation, user):
    name = live.display_name(reservation.user)
    return ManuSensorError(
        409, "modul_belegt", f"Messmodul {device_id} ist bereits mit {name} verbunden.", "modul",
        extra={"reservierung": state(device_id, reservation, user)},
    )


def reserve(device_id, user, take_over=False):
    """Reserves `device_id` for `user` (again: renews it) - its state. Held
    by someone else: 409 modul_belegt, unless `take_over`. The user's other
    module is given back."""
    try:
        return _reserve(device_id, user, take_over)
    except IntegrityError:
        # Reserved at the same moment by someone else (or this user twice).
        return _reserve(device_id, user, take_over)


def _reserve(device_id, user, take_over):
    now = timezone.now()
    # In use now (and new to the inventory: registered).
    modules.register(device_id, user=user, seen_at=now)
    changed = []
    with transaction.atomic(using=DB):
        reservation = (
            ModuleReservation.objects.using(DB).select_for_update().select_related("user")
            .filter(device_id=device_id).first()
        )
        if (reservation is not None and reservation.user_id != user.pk and _active(reservation, now)
                and not take_over):
            raise taken(device_id, reservation, user)
        others = list(
            ModuleReservation.objects.using(DB).select_for_update().filter(user_id=user.pk)
            .exclude(device_id=device_id).values_list("device_id", flat=True)
        )
        if others:
            ModuleReservation.objects.using(DB).filter(user_id=user.pk, device_id__in=others).delete()
            changed += others
        if reservation is None:
            reservation = ModuleReservation.objects.using(DB).create(
                device_id=device_id, user_id=user.pk, reserved_at=now, seen_at=now,
            )
            changed.append(device_id)
        elif reservation.user_id != user.pk or not _active(reservation, now):
            # Taken over, or stale: a new reservation.
            if reservation.user_id != user.pk:
                ilog(f"[module_access] Module {device_id}: user {user.pk} takes over from user {reservation.user_id}")
            reservation.user_id = user.pk
            reservation.reserved_at = now
            reservation.seen_at = now
            reservation.save(using=DB, update_fields=["user", "reserved_at", "seen_at"])
            changed.append(device_id)
        else:
            reservation.seen_at = now
            reservation.save(using=DB, update_fields=["seen_at"])
        for changed_id in changed:
            live.module_changed(changed_id)
    reservation.user = user
    return state(device_id, reservation, user, now)


def release(device_id, user):
    """Gives `device_id` back if `user` holds it - False if not."""
    with transaction.atomic(using=DB):
        deleted, _ = ModuleReservation.objects.using(DB).filter(device_id=device_id, user_id=user.pk).delete()
        if deleted:
            live.module_changed(device_id)
    return bool(deleted)
