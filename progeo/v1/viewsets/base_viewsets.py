import mimetypes
import os
import posixpath
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth import login
from django.contrib.auth.models import Permission, User
from django.http import HttpResponse, JsonResponse
from django.views import View
from django.views.static import serve as serve_media
from rest_framework import status
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication
from rest_framework_simplejwt.exceptions import InvalidToken, TokenError
from rest_framework_simplejwt.views import TokenObtainPairView

from progeo.authentication import ExpiringTokenAuthentication
from progeo.helper import heatmap_video
from progeo.helper.basics import RequestFailed, RequestSuccess, wlog
from progeo.helper.demo import DEMO_LAGEPLAN_PREFIX, is_demo_user
from progeo.helper.mfs_log import create_MfS_log
from progeo.v1.models import DEFAULT_USER_PERMISSIONS, MODULE_PERMISSION_CODES
from progeo.v1.serializers import ProgeoTokenObtainPairSerializer


class StandardResultsSetPagination(PageNumberPagination):
    page_size = 8
    page_size_query_param = "page_size"
    max_page_size = 1000

    def get_paginated_response(self, data):
        return Response({
            "count": self.page.paginator.count,
            "pages": self.page.paginator.num_pages,
            "elements": data,
        })


class AuthenticatedMediaView(View):
    """Serve media files to authenticated users.

    Very large files (backups/exports > 1GB) must not be streamed through
    Python. When ``MEDIA_X_ACCEL`` is configured, this view only performs the
    authentication/authorization and then hands the file off to nginx via the
    ``X-Accel-Redirect`` header; nginx serves it with zero-copy ``sendfile``.
    Authentication stays enforced because the nginx location is ``internal``
    and can only be reached through this header (external requests to it are
    refused by nginx). Without the setting, files are streamed through Django
    as before (dev / non-nginx deployments).
    """

    @staticmethod
    def _authenticated_user(request):
        """The session user, else one from the Authorization header - the
        SPA authenticates via JWT/Token, not the session cookie."""
        if request.user.is_authenticated:
            return request.user
        for authenticator in (JWTAuthentication(), ExpiringTokenAuthentication()):
            try:
                result = authenticator.authenticate(request)
            except (AuthenticationFailed, InvalidToken, TokenError):
                continue
            if result:
                return result[0]
        return None

    def get(self, request, path):
        user = self._authenticated_user(request)
        if user is None:
            # Return a 403 Forbidden response if the user is not authenticated
            return JsonResponse({"code": 403, "reason": "Forbidden"}, status=403)

        # The prefix checks below must see the path that is actually served:
        # "uploads/lageplan/demo_/../../backup/x" would pass them raw.
        path = posixpath.normpath(path.replace("\\", "/")).lstrip("/")
        if path.startswith("..") or path == ".":
            return JsonResponse({"code": 404, "reason": "File not found"}, status=404)

        if path.startswith("backup") and not user.is_superuser:
            # Backups are restricted to superusers.
            return JsonResponse({"code": 403, "reason": "Backups are restricted to superusers"}, status=403)

        # Demo users may only fetch the demo Lageplan images and the heatmap
        # videos they exported.
        if is_demo_user(user) and not (
            path.startswith(DEMO_LAGEPLAN_PREFIX) or heatmap_video.is_result_media_path(path)
        ):
            return JsonResponse({"code": 403, "reason": "Not allowed for this user"}, status=403)

        # Customers fetch only what the portal shows them: the Lagepläne of
        # the locations they see and the heatmap videos they exported - no
        # other customer's plans, exports, setup or import files.
        if (
            not is_demo_user(user)
            and not (user.is_staff or user.is_superuser)
            and not heatmap_video.is_result_media_path(path)
            and not self._visible_lageplan(user, path)
        ):
            return JsonResponse({"code": 403, "reason": "Not allowed for this user"}, status=403)

        full_path = self._resolve_media_path(path)
        if full_path is None or not os.path.isfile(full_path):
            return JsonResponse({"code": 404, "reason": "File not found"}, status=404)

        content_type, _ = mimetypes.guess_type(full_path)
        if content_type is None:
            content_type = "application/octet-stream"

        if settings.MEDIA_X_ACCEL:
            # Hand the file to nginx (internal redirect); no body is streamed
            # through Python. nginx serves Range requests and sets its own
            # Content-Length / Last-Modified / Accept-Ranges.
            response = HttpResponse()
            response["X-Accel-Redirect"] = f"{settings.MEDIA_X_ACCEL.rstrip('/')}/{quote(path)}"
            response["Content-Type"] = content_type
            response["Cache-Control"] = "private, no-store"
            return response

        # Fallback: stream through Django (dev / non-nginx deployments).
        return serve_media(request, path, document_root=settings.MEDIA_ROOT)

    @staticmethod
    def _upload_prefix():
        """uploads/ - the upload folder relative to MEDIA_ROOT, from the
        settings of now (computed at import, it depended on what MEDIA_ROOT
        was when the module happened to be loaded first)."""
        return os.path.relpath(settings.UPLOAD_DIR, settings.MEDIA_ROOT).replace(os.sep, "/") + "/"

    VISIBLE_LAGEPLAN_CACHE_SECONDS = 300

    @classmethod
    def _visible_lageplan(cls, user, path):
        """Whether `path` (normalized, relative to MEDIA_ROOT) is the file of
        a ProgeoLageplan of a location `user` sees. Cached per user and path:
        a plan view loads its images again and again."""
        prefix = cls._upload_prefix()
        if not path.startswith(prefix):
            return False
        from django.core.cache import cache

        from progeo.helper.location_access import user_accounts, visible_locations_by_db
        from progeo.v1.models import ProgeoLageplan

        name = path[len(prefix):]
        key = f"progeo:media-lageplan:{user.pk}:{name}"
        try:
            cached = cache.get(key)
        except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: check it
            wlog(f"media access cache not readable: {exc!r}", tag="[MEDIA]")
            cached = None
        if cached is not None:
            return cached
        visible = any(
            ProgeoLageplan.objects.using(db_name).filter(location_id__in=location_ids, lageplan=name).exists()
            for account in user_accounts(user)
            for db_name, location_ids in visible_locations_by_db(user, account).items()
        )
        try:
            cache.set(key, visible, cls.VISIBLE_LAGEPLAN_CACHE_SECONDS)
        except Exception as exc:  # noqa: BLE001 - cache (Redis) unavailable: checked again next time
            wlog(f"media access not cached: {exc!r}", tag="[MEDIA]")
            return visible
        return visible

    @staticmethod
    def _resolve_media_path(path):
        """Resolve ``path`` inside MEDIA_ROOT, rejecting any traversal."""
        media_root = os.path.realpath(settings.MEDIA_ROOT)
        candidate = os.path.realpath(os.path.join(media_root, path))
        if candidate != media_root and not candidate.startswith(media_root + os.sep):
            return None
        return candidate


class ProgeoTokenObtainPairView(TokenObtainPairView):
    serializer_class = ProgeoTokenObtainPairSerializer

    def post(self, request, *args, **kwargs) -> Response:
        serializer = self.get_serializer(data=request.data)
        from ipware import get_client_ip
        _ip, _is_routable = get_client_ip(request)
        try:
            serializer.is_valid(raise_exception=True)
        except TokenError as e:
            raise InvalidToken(e.args[0]) from e

        # serializer.user was resolved by the auth backend, which accepts the
        # username or email, case-insensitively - don't re-look it up by the
        # raw (possibly differently-cased/email) "username" field.
        user = serializer.user
        # No session for a pending access request: SessionAuthentication
        # would bypass PendingAccessMiddleware, which checks the JWT.
        from progeo.helper.access_requests import is_pending_user

        if not is_pending_user(user):
            login(request, user)
            # Favorites loaded in the background - the first one opened is fast.
            from progeo.helper import login_warmup

            login_warmup.schedule(user)

        create_MfS_log(request)

        return Response(serializer.validated_data, status=status.HTTP_200_OK)


DEFAULT_USER_PERMISSION_CODES = frozenset(code for code, _ in DEFAULT_USER_PERMISSIONS)


class UserModulePermissionView(APIView):
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _permission_queryset(codes):
        return Permission.objects.filter(
            codename__in=codes,
            content_type__app_label="progeo",
            content_type__model="usermodulepermissions",
        )

    @staticmethod
    def _permission_payload(user, extra_codes=()):
        values = {}
        for code in MODULE_PERMISSION_CODES:
            values[code] = code in extra_codes or user.has_perm(f"progeo.{code}")
        enabled = [code for code, is_enabled in values.items() if is_enabled]
        return {
            "user_id": user.pk,
            "username": user.username,
            "permissions": values,
            "enabled": enabled,
        }

    @staticmethod
    def _as_normal_user(user):
        """`user` without the superuser shortcut (has_perm is always true for
        a superuser) - for the portal's "show as normal user" view. A fresh
        instance: the permission caches of `user` were filled as superuser."""
        if not user.is_superuser:
            return user
        plain = User.objects.get(pk=user.pk)
        plain.is_superuser = False
        return plain

    def get(self, request, *args, **kwargs):
        from progeo.helper import activity, airtable

        user = request.user
        # Whether the frontend sends usage events (with the user's consent) -
        # from the real user, also in the "show as normal user" view. And
        # whether Airtable is configured: without it the frontend hides its
        # buttons and panels.
        tracking = {"activity_tracking": activity.tracking_allowed(request), "airtable": airtable.configured()}
        if request.GET.get("as_user") and user.is_superuser:
            # A superuser rarely holds explicit grants - the defaults every
            # new user gets keep the portal usable in this view.
            return RequestSuccess({
                **self._permission_payload(self._as_normal_user(user), DEFAULT_USER_PERMISSION_CODES), **tracking,
            })
        return RequestSuccess({**self._permission_payload(user), **tracking})

    def post(self, request, *args, **kwargs):
        if not request.user.is_staff and not request.user.is_superuser:
            return Response({"success": False, "reason": "Admin permission required"}, status=403)

        user_id = request.data.get("user_id")
        if not user_id:
            return RequestFailed({"reason": "Missing user_id"})

        target = User.objects.filter(pk=user_id).first()
        if not target:
            return RequestFailed({"reason": "Unknown user"})

        add_codes = request.data.get("add", []) or []
        remove_codes = request.data.get("remove", []) or []

        if not isinstance(add_codes, list) or not isinstance(remove_codes, list):
            return RequestFailed({"reason": "'add' and 'remove' must be arrays"})

        requested_codes = set(add_codes + remove_codes)
        invalid_codes = [code for code in requested_codes if code not in MODULE_PERMISSION_CODES]
        if invalid_codes:
            return RequestFailed({"reason": f"Invalid permission codes: {sorted(invalid_codes)}"})

        # The same rule as the Benutzerverwaltung: the permissions staff hold
        # themselves (superusers all) - and the customer admin one, which only
        # staff grant.
        from progeo.v1.viewsets.staff_admin_viewset import _grantable_codes

        grantable = _grantable_codes(request.user)
        forbidden_adds = [code for code in add_codes if code not in grantable]
        if forbidden_adds:
            return Response(
                {
                    "success": False,
                    "reason": "You may only grant permissions you have yourself",
                    "forbidden_permissions": sorted(forbidden_adds),
                },
                status=403,
            )

        permissions = {
            perm.codename: perm
            for perm in self._permission_queryset(requested_codes)
        }
        missing = [code for code in requested_codes if code not in permissions]
        if missing:
            return Response(
                {"success": False, "reason": f"Permissions missing in database: {sorted(missing)}"},
                status=500,
            )

        for code in add_codes:
            target.user_permissions.add(permissions[code])

        for code in remove_codes:
            target.user_permissions.remove(permissions[code])

        return RequestSuccess(self._permission_payload(target))

