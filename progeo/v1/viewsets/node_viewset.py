"""The node sync endpoints (docs/specs/node_sync.md), all below /v1/node/.

On a root server (PROGEO_CONFIG_IS_ROOT_SERVER, helper/node_root.py):
- POST register/                      a node redeems its registration token
- GET  sync/                          the account's project data ("Node" credentials)
- POST sync/push/                     the node's changes
- POST sync/measurements/             the node's measurements
- GET / POST sync/file/<uid>/         a Lageplan's file
- GET / POST servers/, POST servers/<id>/(disable|enable)/   staff: the nodes and their tokens

On a node server (PROGEO_CONFIG_IS_NODE_SERVER, helper/node_link.py), staff only:
- GET  link/                          is it registered, the last run
- POST link/register/                 register with the root (token + account name)
- POST link/sync/                     run the sync now

Every other server answers 404 (link/ says "no node server")."""

from functools import wraps

from django.conf import settings
from django.http import FileResponse
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import (
    ExpiringTokenAuthentication,
    IsNodeRequest,
    NodeAuthentication,
)
from progeo.decorator import require_staff_permissions
from progeo.helper import node_link, node_root
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.node_objects import PROTOCOL_VERSION
from progeo.v1.models import ProgeoNode

NODE_AUTH = {"authentication_classes": [NodeAuthentication], "permission_classes": [IsNodeRequest]}


class NodeRegisterThrottle(AnonRateThrottle):
    """The registration is open to anyone with a token: few tries per address."""

    scope = "node_register"
    rate = "20/hour"


def _not_found():
    return Response({"success": False, "reason": "Not found"}, status=404)


def _on(setting):
    """The action exists only on a server with `setting` on - else 404."""
    def decorator(view):
        @wraps(view)
        def wrapper(self, request, *args, **kwargs):
            if not getattr(settings, setting, False):
                return _not_found()
            try:
                return view(self, request, *args, **kwargs)
            except (node_root.NodeError, node_link.LinkError) as exc:
                return RequestFailed({"reason": exc.reason, "code": exc.code}, status=exc.status)
        return wrapper
    return decorator


root_only = _on("PROGEO_CONFIG_IS_ROOT_SERVER")
node_only = _on("PROGEO_CONFIG_IS_NODE_SERVER")


def _body(request) -> dict:
    """The JSON object of a node's request; a newer protocol is refused."""
    data = request.data if isinstance(request.data, dict) else {}
    version = data.get("version", PROTOCOL_VERSION)
    if not isinstance(version, int) or version > PROTOCOL_VERSION:
        raise node_root.NodeError("version", f"This root server speaks node sync version {PROTOCOL_VERSION}.")
    return data


def _node_row(node) -> dict:
    return {
        "id": node.pk,
        "label": node.label,
        "state": "disabled" if node.disabled else ("registered" if node.is_registered else "pending"),
        "account": {"id": node.account_id, "name": node.account.name} if node.account_id else None,
        "created": node.created,
        "registration_expires_at": None if node.is_registered else node.registration_expires_at,
        "registered_at": node.registered_at,
        "last_seen_at": node.last_seen_at,
        "info": node.info,
    }


class NodeViewSet(viewsets.ViewSet):
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    # ------------------------------------------------------------------ root: a node's requests

    @action(detail=False, url_path="register", methods=["POST"], authentication_classes=[],
            permission_classes=[AllowAny], throttle_classes=[NodeRegisterThrottle])
    @root_only
    def register(self, request, *args, **kwargs):
        body = _body(request)
        return RequestSuccess(node_root.register(body.get("token"), body.get("account_name"), body.get("info")))

    @action(detail=False, url_path="sync", methods=["GET"], **NODE_AUTH)
    @root_only
    def sync(self, request, *args, **kwargs):
        return RequestSuccess(node_root.snapshot(request.auth, request.query_params.get("revision")))

    @action(detail=False, url_path="sync/push", methods=["POST"], **NODE_AUTH)
    @root_only
    def push(self, request, *args, **kwargs):
        return RequestSuccess(node_root.push(request.auth, _body(request).get("objects")))

    @action(detail=False, url_path="sync/measurements", methods=["POST"], **NODE_AUTH)
    @root_only
    def measurements(self, request, *args, **kwargs):
        return RequestSuccess(node_root.store_measurements(request.auth, _body(request).get("measurements")))

    @action(detail=False, url_path=r"sync/file/(?P<uid>[0-9a-f]{32})", methods=["GET", "POST"], **NODE_AUTH)
    @root_only
    def plan_file(self, request, uid=None, *args, **kwargs):
        if request.method == "POST":
            return RequestSuccess(
                node_root.store_file(request.auth, uid, request.FILES.get("file"), request.data.get("ext"))
            )
        path, ext = node_root.plan_file(request.auth, uid)
        return FileResponse(open(path, "rb"), as_attachment=True, filename=f"{uid}{ext}")  # noqa: SIM115 - FileResponse closes it

    # ------------------------------------------------------------------ root: staff

    @action(detail=False, url_path="servers", methods=["GET", "POST"])
    @root_only
    @require_staff_permissions()
    def servers(self, request, *args, **kwargs):
        """GET: every node. POST {"label", "valid_days"?}: a new node with its
        one-time registration token - in this answer only."""
        if request.method == "POST":
            data = request.data if isinstance(request.data, dict) else {}
            try:
                valid_days = int(data.get("valid_days") or node_root.REGISTRATION_VALID_DAYS)
                node, token = node_root.create_registration(data.get("label"), valid_days)
            except (TypeError, ValueError) as exc:
                return RequestFailed({"reason": str(exc) or "Invalid valid_days"})
            return RequestSuccess({"node": _node_row(node), "token": token})
        nodes = ProgeoNode.objects.using(node_root.DB).select_related("account")
        return RequestSuccess({"nodes": [_node_row(node) for node in nodes]})

    @action(detail=False, url_path=r"servers/(?P<node_id>\d+)/(?P<state>disable|enable)", methods=["POST"])
    @root_only
    @require_staff_permissions()
    def set_state(self, request, node_id=None, state=None, *args, **kwargs):
        node = ProgeoNode.objects.using(node_root.DB).select_related("account").filter(pk=node_id).first()
        if node is None:
            return _not_found()
        node_root.set_disabled(node, state == "disable")
        return RequestSuccess({"node": _node_row(node)})

    # ------------------------------------------------------------------ node: its own link

    @action(detail=False, url_path="link", methods=["GET"])
    @require_staff_permissions()
    def link(self, request, *args, **kwargs):
        return RequestSuccess(node_link.status())

    @action(detail=False, url_path="link/register", methods=["POST"])
    @node_only
    @require_staff_permissions()
    def link_register(self, request, *args, **kwargs):
        data = request.data if isinstance(request.data, dict) else {}
        status = node_link.register(data.get("token"), data.get("account_name"))
        # The first run right away: the page shows at once that the link works.
        node_link.run_sync(trigger="register")
        return RequestSuccess(node_link.status() or status)

    @action(detail=False, url_path="link/sync", methods=["POST"])
    @node_only
    @require_staff_permissions()
    def link_sync(self, request, *args, **kwargs):
        result = node_link.run_sync(trigger="manual")
        if result.get("skipped"):
            return RequestFailed({"reason": result["skipped"], "code": "skipped", **node_link.status()}, status=409)
        if not result.get("ok"):
            return RequestFailed(
                {"reason": result.get("error"), "code": result.get("code"), **node_link.status()}, status=502
            )
        return RequestSuccess(node_link.status())
