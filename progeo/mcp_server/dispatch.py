"""The MCP tools read through the portal's own API: a GET request in the name
of the token's user, handled in this process by Django's full stack -
middlewares (pending access, 2FA setup, impersonation), DRF authentication,
module permissions, location scoping, caches. So an agent sees exactly what
its user sees in the portal, and no tool has its own permission logic.

The user is authenticated with a JWT made here for this one request - with
the claims of a login (add_portal_claims), valid for minutes, never sent
anywhere. GET only: nothing here can change data, and read_only_connections()
makes every database session of the process read-only on top.
"""
import json
from dataclasses import dataclass
from datetime import timedelta
from functools import cache
from typing import Any

from django.conf import settings
from django.core.handlers.base import BaseHandler
from django.db.backends.signals import connection_created
from django.test import RequestFactory

INTERNAL_JWT_LIFETIME = timedelta(minutes=5)


@dataclass(frozen=True)
class ApiResult:
    status: int
    data: Any

    @property
    def ok(self) -> bool:
        return 200 <= self.status < 300


@cache
def _handler() -> BaseHandler:
    """Django's request handler with the project's middlewares, loaded once."""
    handler = BaseHandler()
    handler.load_middleware()
    return handler


def internal_host() -> str:
    """A Host header the host check (ALLOWED_HOSTS) accepts."""
    for host in settings.ALLOWED_HOSTS:
        if host and host != "*" and not host.startswith("."):
            return host
    return "localhost"


def internal_jwt(user) -> str:
    from rest_framework_simplejwt.tokens import AccessToken

    from progeo.v1.serializers.accounts import add_portal_claims

    # AccessToken.for_user stores nothing (only refresh tokens are recorded
    # for the blacklist) - it works on a read-only connection.
    token = add_portal_claims(AccessToken.for_user(user), user)
    token.set_exp(lifetime=INTERNAL_JWT_LIFETIME)
    return str(token)


def api_get(user, path: str, params: dict | None = None) -> ApiResult:
    """GET `path` (e.g. "/v1/location/min/") as `user`. Parameters that are
    None are left out. Blocking: the server calls it in a worker thread,
    which also drops stale connections (server._in_worker)."""
    params = {key: value for key, value in (params or {}).items() if value is not None}
    request = RequestFactory().get(
        path,
        data=params,
        secure=True,
        HTTP_HOST=internal_host(),
        HTTP_ACCEPT="application/json",
        HTTP_AUTHORIZATION=f"Bearer {internal_jwt(user)}",
        HTTP_X_FORWARDED_PROTO="https",
        REMOTE_ADDR="127.0.0.1",
    )
    response = _handler().get_response(request)
    # Not response.close(): it sends request_finished, whose
    # close_old_connections would end the caller's open transaction (the
    # tests'). A GET's response holds no files; the worker thread drops stale
    # connections itself (server._in_worker).
    return ApiResult(response.status_code, _body(response))


def _body(response):
    if getattr(response, "streaming", False):
        return {"note": "file download - not available over MCP", "content_type": response.get("Content-Type")}
    content = response.content
    if not content:
        return None
    try:
        return json.loads(content)
    except ValueError:
        return {"note": "not JSON", "content_type": response.get("Content-Type"), "bytes": len(content)}


def read_only_connections():
    """Every database session this process opens from now on is read-only
    (Postgres refuses INSERT/UPDATE/DELETE): a GET view that writes after
    all fails instead of changing staging's data. For the MCP process only -
    never in the backend."""
    connection_created.connect(_set_read_only, dispatch_uid="progeo.mcp_server.read_only")


def _set_read_only(sender, connection, **kwargs):
    if connection.vendor != "postgresql":
        return
    # Raw SQL: a constant session setting the ORM has no API for (no
    # parameters, nothing to inject). Covers every alias - default, account
    # and the ~1000 project databases - as they connect.
    with connection.cursor() as cursor:
        cursor.execute("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY")
