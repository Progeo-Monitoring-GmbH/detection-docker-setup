"""The endpoints of the LUA Flasher app (docs/specs/lua_flasher.md), under
/v1/flasher/. The answers are what the app's client (progeo-core,
BackendClient.execute) expects:

- success: always a JSON body ({"stored": true} when there is nothing else);
- 400 {"reason"}: shown to the user;
- 403 {"missing_permissions": [...]} - or {"reason"} for a location the
  user may not open (profiles);
- 404 {"reason"}: unknown router/profile (GET routers/<serial>/: a new router);
- 409 {"reason", "current"}: profiles only, base_version is not current;
- 500 {"reason"}: a stored secret cannot be decrypted - never "empty".

Permissions: module_flasher_enabled for everything (also to WRITE
credentials), module_routers_credentials to READ them (GET routers/<serial>/
then has "credentials") and to download backups (admin). Assignments
(assignments.py): GET assigned/ - what staff assigned to the user - needs
only a login; assignments/ is for staff (is_staff or is_superuser), as are
GET photos/, photos/<id>/image/ and POST photos/<id>/delete/ (the photos
on the staff page)."""

import uuid

from django.http import HttpResponse
from rest_framework.exceptions import AuthenticationFailed, NotAuthenticated, ParseError
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import has_module_permissions
from progeo.flasher import assignments, crypto, photos, profiles, routers
from progeo.flasher.common import FlasherError, audit, language, not_found, parse_time, say, t
from progeo.flasher.models import FlasherAudit
from progeo.helper.basics import elog

PERMISSION = "module_flasher_enabled"
CREDENTIALS_PERMISSION = "module_routers_credentials"
STORED = {"stored": True}
UNREADABLE = t("Gespeicherte Zugangsdaten können nicht entschlüsselt werden. Bitte den Administrator informieren.",
              "Stored credentials cannot be decrypted. Please inform the administrator.")


class _FlasherView(APIView):
    # JWT first: its 401 carries WWW-Authenticate (else DRF answers 403) -
    # the app renews the token on a 401 and tries again.
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication]
    # Checked in initial() - the 403 lists the missing permission.
    permission_classes = []

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        user = request.user
        if not getattr(user, "is_authenticated", False):
            raise NotAuthenticated()
        self.check_flasher_permission(user)

    def check_flasher_permission(self, user):
        if not has_module_permissions(user, PERMISSION):
            raise FlasherError(403, t("Keine Berechtigung für den LUA Flasher.", "No permission for the LUA Flasher."),
                               missing_permissions=[PERMISSION])

    def handle_exception(self, exc):
        # The reason in the language of the app or portal (Accept-Language).
        lang = language(self.request)
        if isinstance(exc, FlasherError):
            return Response(exc.body(lang), status=exc.status)
        if isinstance(exc, crypto.Unreadable):
            # Never as "empty": the app would take "no password" for the truth.
            elog(f"{self.request.method} {self.request.path}: a stored secret cannot be decrypted "
                 f"({exc}) - FLASHER_ENCRYPTION_KEY/SECRET_KEY changed without rotate_encryption_keys?",
                 tag="[FLASHER]")
            return Response({"reason": say(UNREADABLE, lang)}, status=500)
        if isinstance(exc, ParseError):
            return Response({"reason": say(t("Kein gültiges JSON.", "Invalid JSON."), lang)}, status=400)
        if isinstance(exc, NotAuthenticated | AuthenticationFailed):
            response = super().handle_exception(exc)
            response.data = {"reason": say(t("Bitte anmelden.", "Please log in."), lang), **(response.data or {})}
            return response
        return super().handle_exception(exc)


def _changed_since(request):
    value = request.query_params.get("changed_since")
    return parse_time(value, "changed_since") if value else None


# ---------------------------------------------------------------------------- routers

class RoutersView(_FlasherView):
    """GET routers/ (3.6): every record without credentials."""

    def get(self, request):
        return Response({"routers": routers.list_records(_changed_since(request))})


class RouterView(_FlasherView):
    """GET (3.1) / POST (3.2) routers/<serial>/."""

    def get(self, request, serial):
        record = routers.find(serial)
        if record is None:
            raise not_found(t("Router unbekannt.", "Unknown router."))
        result = routers.record_answer(record)
        if has_module_permissions(request.user, CREDENTIALS_PERMISSION) or \
                routers.credentials_assigned(request.user, record):
            latest = routers.latest_credentials(record)
            if latest is not None:
                version, result["credentials"] = latest
                audit(request.user, FlasherAudit.Action.CREDENTIALS_READ, serial=record.serial, version=version)
        return Response(result)

    def post(self, request, serial):
        return Response(routers.save_record(serial, request.data, request.user))


class RouterCredentialsView(_FlasherView):
    """POST routers/<serial>/credentials/ (3.3) - no secret in the answer."""

    def post(self, request, serial):
        version, _created = routers.store_credentials(serial, request.data, request.user)
        return Response({"stored": True, "version": version})


class RouterReportsView(_FlasherView):
    """POST routers/<serial>/reports/ (3.4)."""

    def post(self, request, serial):
        routers.store_report(serial, request.data, request.user)
        return Response(STORED)


class RouterBackupsView(_FlasherView):
    """POST routers/<serial>/backups/ (3.5)."""

    def post(self, request, serial):
        routers.store_backup(serial, request.data, request.user)
        return Response(STORED)


# ---------------------------------------------------------------------------- photos

class PhotosView(_FlasherView):
    """POST photos/ (3.7): a photo of an installation - GET photos/ (3.8):
    the list for the staff page, staff only."""

    def check_flasher_permission(self, user):
        if self.request.method == "GET":
            assignments.check_staff(user)
        else:
            super().check_flasher_permission(user)

    def get(self, request):
        return Response(photos.list_photos(request.query_params))

    def post(self, request):
        photo, new = photos.store_photo(request.data, request.user)
        return Response({"stored": True, "id": str(photo.pk), "new": new})


class PhotoImageView(_FlasherView):
    """GET photos/<id>/image/ (3.8): the file, ?thumb=1 a small JPEG - staff
    only. Private: never in a shared cache; a photo does not change."""

    def check_flasher_permission(self, user):
        assignments.check_staff(user)

    def get(self, request, photo_id):
        photo = photos.get_photo(photo_id)
        thumb = request.query_params.get("thumb") in ("1", "true")
        content, content_type = photos.photo_content(photo, thumb=thumb)
        response = HttpResponse(content, content_type=content_type)
        response["Cache-Control"] = "private, max-age=86400"
        response["X-Content-Type-Options"] = "nosniff"
        return response


class PhotoDeleteView(_FlasherView):
    """POST photos/<id>/delete/: removes the photo and its file - staff only."""

    def check_flasher_permission(self, user):
        assignments.check_staff(user)

    def post(self, request, photo_id):
        return Response(photos.delete_photo(photo_id, request.user))


# ---------------------------------------------------------------------------- profiles

def _profile_id(value):
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise not_found(t("Profil unbekannt.", "Unknown profile.")) from None


class ProfilesView(_FlasherView):
    """GET profiles/?project=&changed_since= (4.1)."""

    def get(self, request):
        project = request.query_params.get("project") or None
        return Response({"profiles": profiles.list_profiles(request, project, _changed_since(request))})


class ProfileView(_FlasherView):
    """GET (4.2) / PUT (4.3) / DELETE (4.4) profiles/<id>/."""

    def get(self, request, profile_id):
        return Response(profiles.get_profile(request, _profile_id(profile_id)))

    def put(self, request, profile_id):
        return Response(profiles.save_profile(request, _profile_id(profile_id), request.data))

    def delete(self, request, profile_id):
        return Response(profiles.delete_profile(request, _profile_id(profile_id)))


# ---------------------------------------------------------------------------- assignments

class AssignedView(_FlasherView):
    """GET assigned/: the profiles and routers staff assigned to the user -
    the app checks it on its own. The assignment is the grant: no module
    permission needed (nothing assigned: two empty lists)."""

    def check_flasher_permission(self, user):
        pass

    def get(self, request):
        return Response(assignments.assigned_for(request))


class _StaffView(_FlasherView):
    def check_flasher_permission(self, user):
        assignments.check_staff(user)


class AssignmentsView(_StaffView):
    """GET assignments/ (the staff page's data) / POST assignments/ (assign)."""

    def get(self, request):
        return Response(assignments.overview(request))

    def post(self, request):
        return Response(assignments.assign(request, request.data))


class AssignmentsRemoveView(_StaffView):
    """POST assignments/remove/ {"ids": [...]}."""

    def post(self, request):
        return Response(assignments.remove(request, request.data))
