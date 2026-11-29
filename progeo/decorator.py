import logging
import time
from functools import wraps

from django.conf import settings
from rest_framework import status
from rest_framework.response import Response

from progeo.helper.basics import dlog, ilog
from progeo.logging import mask_sensitive

_logger = logging.getLogger(__name__)


def calc_runtime(func):
    @wraps(func)
    def _wrapper(*args, **kwargs):
        start_time = time.perf_counter()
        result = func(*args, **kwargs)
        end_time = time.perf_counter()
        total_time = end_time - start_time
        # Quiet by default: INFO only with REQUEST_RUNTIME_LOG, else a DEBUG record (LOG_LEVEL=DEBUG).
        if getattr(settings, "REQUEST_RUNTIME_LOG", False):
            log = ilog
        elif _logger.isEnabledFor(logging.DEBUG):
            log = dlog
        else:
            return result  # skip building the repr of every request
        # args holds the request, whose repr shows the URL with the device's token.
        log(mask_sensitive(f"{total_time:.4f}s\t\trequest='{func.__name__}{args}' kwargs={kwargs}"), tag="[RUNTIME]")
        return result

    return _wrapper


def _extract_request(args):
    if not args:
        return None

    candidate = args[0]
    if hasattr(candidate, "method") and hasattr(candidate, "user"):
        return candidate

    if len(args) > 1:
        candidate = args[1]
        if hasattr(candidate, "method") and hasattr(candidate, "user"):
            return candidate

    return None


def has_module_permissions(user, *permission_codes) -> bool:
    """True when ``user`` (staff/superusers always) holds every code.

    Same semantics as ``require_module_permissions`` but callable inside an
    action whose requirement depends on e.g. the HTTP method.
    """
    if not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_staff", False) or getattr(user, "is_superuser", False):
        return True
    return all(user.has_perm(f"progeo.{code}") for code in permission_codes)


def holds_permission(user, *permission_codes) -> bool:
    """True when ``user`` holds every code itself - only superusers pass
    without. Unlike has_module_permissions staff are no exception: the
    permissions that unlock single buttons (module_user_*, the admin panel's
    sections, merging locations) are granted to staff like to anyone else -
    the frontend hides the buttons the same way (usePermissions)."""
    if not getattr(user, "is_authenticated", False) or not getattr(user, "is_active", False):
        return False
    if getattr(user, "is_superuser", False):
        return True
    return all(user.has_perm(f"progeo.{code}") for code in permission_codes)


def missing_held_permissions(user, *permission_codes) -> list:
    """The codes of `permission_codes` `user` does not hold (holds_permission)."""
    return [code for code in permission_codes if not holds_permission(user, code)]


def require_held_permissions(*permission_codes):
    """require_module_permissions with holds_permission: staff need the codes too."""
    def _decorator(wrapped_function):
        @wraps(wrapped_function)
        def _wrapper(*args, **kwargs):
            request = _extract_request(args)
            user = getattr(request, "user", None)
            if not getattr(user, "is_authenticated", False):
                return Response({"success": False, "reason": "Authentication required"},
                                status=status.HTTP_401_UNAUTHORIZED)
            missing = missing_held_permissions(user, *permission_codes)
            if missing:
                return permission_denied_response(missing)
            return wrapped_function(*args, **kwargs)

        return _wrapper

    return _decorator


def staff_permissions_denied(user, *permission_codes):
    """403 response unless an active staff user holds each required code."""
    if not getattr(user, "is_authenticated", False) or not getattr(user, "is_active", False):
        return Response({"success": False, "reason": "Authentication required"},
                        status=status.HTTP_401_UNAUTHORIZED)
    if not (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
        return Response({"success": False, "reason": "Staff access required"},
                        status=status.HTTP_403_FORBIDDEN)
    missing = missing_held_permissions(user, *permission_codes)
    return permission_denied_response(missing) if missing else None


def require_staff_permissions(*permission_codes):
    """Require a staff role and held module permissions, including for staff."""
    def _decorator(wrapped_function):
        @wraps(wrapped_function)
        def _wrapper(*args, **kwargs):
            request = _extract_request(args)
            if request is None:
                raise RuntimeError("require_staff_permissions could not resolve request argument")
            denied = staff_permissions_denied(getattr(request, "user", None), *permission_codes)
            if denied is not None:
                return denied
            return wrapped_function(*args, **kwargs)

        _wrapper.required_staff_permissions = permission_codes
        return _wrapper

    return _decorator


def permission_denied_response(missing_permissions) -> Response:
    """403 Response shaped like the one require_module_permissions returns."""
    return Response(
        {
            "success": False,
            "reason": "Missing required permissions",
            "missing_permissions": list(missing_permissions),
        },
        status=status.HTTP_403_FORBIDDEN,
    )


def require_module_permissions(*permission_codes):
    def _decorator(wrapped_function):
        @wraps(wrapped_function)
        def _wrapper(*args, **kwargs):
            request = _extract_request(args)
            if request is None:
                raise RuntimeError("require_module_permissions could not resolve request argument")

            user = getattr(request, "user", None)
            if not getattr(user, "is_authenticated", False):
                return Response(
                    {"success": False, "reason": "Authentication required"},
                    status=status.HTTP_401_UNAUTHORIZED,
                )

            if getattr(user, "is_staff", False) or getattr(user, "is_superuser", False):
                return wrapped_function(*args, **kwargs)

            missing_permissions = [
                code for code in permission_codes if not user.has_perm(f"progeo.{code}")
            ]
            if missing_permissions:
                return Response(
                    {
                        "success": False,
                        "reason": "Missing required permissions",
                        "missing_permissions": missing_permissions,
                    },
                    status=status.HTTP_403_FORBIDDEN,
                )

            return wrapped_function(*args, **kwargs)

        _wrapper.required_module_permissions = permission_codes
        return _wrapper

    return _decorator
