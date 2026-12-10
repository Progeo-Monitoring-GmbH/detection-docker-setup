import re

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import Count, Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import staff_permissions_denied
from progeo.helper import help_requests
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.device_kinds import CLIMATE, KINDS
from progeo.v1.models import ProgeoEscalation, ProgeoEscalationEntry, ProgeoLocation
from progeo.v1.serializers import ProgeoEscalationSerializer, user_label

# Escalations, like the locations they point to, live in "default".
DB = "default"

TITLE_MAX = ProgeoEscalation._meta.get_field("title").max_length
TEXT_MAX = 5000

Status = ProgeoEscalation.Status
Kind = ProgeoEscalationEntry.Kind


def _failed(reason, status_code):
    """Like RequestFailed (always 400), with another status code."""
    return Response({"success": False, "reason": reason}, status=status_code)


def _staff_users():
    """The users an escalation can be assigned to: staff and superusers."""
    return User.objects.using(DB).filter(Q(is_staff=True) | Q(is_superuser=True), is_active=True)


def _text(request, field="text"):
    """(text, error) - an optional message, stripped, at most TEXT_MAX characters."""
    value = request.data.get(field) if hasattr(request.data, "get") else None
    if value is None:
        return "", None
    if not isinstance(value, str):
        return None, RequestFailed({"reason": f"{field} must be a string"})
    value = value.strip()
    if len(value) > TEXT_MAX:
        return None, RequestFailed({"reason": f"{field} is limited to {TEXT_MAX} characters"})
    return value, None


# The status page's settings an escalation keeps (frontend statusViewState.ts).
VIEW_KINDS = {"roof", "zeitreihe"}
# "latest": the newest measurement only (the status page's "Letzte Messung").
VIEW_RANGES = {"latest", "24h", "7d", "30d", "90d", "180d", "1y", "3y"}
VIEW_PROFILES = {"diff", "wp", "ep", "sum"}
VIEW_SENSORS_MAX = 100
VIEW_SENSOR_ID = re.compile(r"^(sensor-\d{1,6}|\d{1,6}:\d{1,4})$")


def clean_view_state(raw):
    """(state, error) - the status view of `raw` with only the known settings
    (view, range, step, at, sensor, sensors, profile, tab), each checked;
    None for no view. Unknown keys are dropped, a wrong value is an error."""
    if raw in (None, "", {}):
        return None, None
    if not isinstance(raw, dict):
        return None, "view_state must be an object"
    state = {}
    view = raw.get("view")
    if view is not None:
        if view not in VIEW_KINDS:
            return None, "view_state.view must be roof or zeitreihe"
        state["view"] = view
    time_range = raw.get("range")
    if time_range is not None:
        if time_range not in VIEW_RANGES:
            return None, "view_state.range is unknown"
        state["range"] = time_range
    step = raw.get("step")
    if step is not None:
        if isinstance(step, bool) or not isinstance(step, int) or not 0 < step <= 31 * 24 * 3600:
            return None, "view_state.step must be seconds"
        state["step"] = step
    at = raw.get("at")
    if at is not None:
        parsed = parse_datetime(at) if isinstance(at, str) else None
        if parsed is None:
            return None, "view_state.at must be an ISO date and time"
        state["at"] = at
    sensor = raw.get("sensor")
    if sensor is not None:
        if isinstance(sensor, bool) or not isinstance(sensor, int) or sensor < 0:
            return None, "view_state.sensor must be a sensor number"
        state["sensor"] = sensor
    sensors = raw.get("sensors")
    if sensors is not None:
        if (not isinstance(sensors, list) or len(sensors) > VIEW_SENSORS_MAX
                or not all(isinstance(entry, str) and VIEW_SENSOR_ID.match(entry) for entry in sensors)):
            return None, "view_state.sensors must be a list of sensor ids"
        state["sensors"] = list(dict.fromkeys(sensors))
    profile = raw.get("profile")
    if profile is not None:
        if profile not in VIEW_PROFILES:
            return None, "view_state.profile is unknown"
        state["profile"] = profile
    # The tab of a location with leak devices and climate sensors
    # (helper/device_kinds.py) - leak is the default, not stored.
    tab = raw.get("tab")
    if tab is not None:
        if tab not in KINDS:
            return None, "view_state.tab must be leak or climate"
        if tab == CLIMATE:
            state["tab"] = tab
    return state or None, None


class EscalationViewSet(viewsets.ViewSet):
    """Escalations of projects (ProgeoEscalation) and their protocol.

    Staff (is_staff or is_superuser) see every escalation, open one, comment on
    it, assign it, change its status and close it - at most one open escalation
    per project. Every change is protocolled as a ProgeoEscalationEntry, with
    the message given along with it.

        GET  /v1/escalation/?state=open|closed|all&location=<id>
        POST /v1/escalation/                {location, title, text?, assigned_to?, view_state?}
        GET  /v1/escalation/<pk>/           with its protocol (entries)
        POST /v1/escalation/<pk>/comment/   {text, to_customer?}
        POST /v1/escalation/<pk>/status/    {status, text?}
        POST /v1/escalation/<pk>/assign/    {assigned_to: user id | null, text?}
        POST /v1/escalation/<pk>/close/     {text?}
        GET  /v1/escalation/staff/          the users it can be assigned to
    """

    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _denied(request, superuser=False):
        """A failure response unless the user may access escalations."""
        if superuser:
            return None if getattr(request.user, "is_superuser", False) else _failed("Superuser access required", 403)
        return staff_permissions_denied(request.user, "module_escalations_enabled")

    @staticmethod
    def _queryset():
        return ProgeoEscalation.objects.using(DB).select_related(
            "location", "assigned_to", "created_by", "closed_by"
        )

    def _escalation(self, request, pk):
        """(escalation, error) - a staff user's escalation by pk."""
        denied = self._denied(request)
        if denied:
            return None, denied
        try:
            escalation = self._queryset().filter(pk=int(pk)).first()
        except (TypeError, ValueError):
            escalation = None
        if escalation is None:
            return None, _failed("Escalation not found", 404)
        return escalation, None

    @staticmethod
    def _detail(escalation):
        escalation = (
            ProgeoEscalation.objects.using(DB)
            .select_related("location", "assigned_to", "created_by", "closed_by")
            .prefetch_related("entries__author")
            .get(pk=escalation.pk)
        )
        return RequestSuccess({"escalation": ProgeoEscalationSerializer(escalation, context={"entries": True}).data})

    @staticmethod
    def _protocol(escalation, request, kind, text="", data=None):
        ProgeoEscalationEntry.objects.using(DB).create(
            escalation=escalation, kind=kind, author_id=request.user.pk, text=text, data=data or {}
        )

    # ------------------------------------------------------------------ list / create

    def list(self, request, *args, **kwargs):
        denied = self._denied(request)
        if denied:
            return denied
        queryset = self._queryset().annotate(entry_count=Count("entries"))
        state = request.query_params.get("state", "all")
        if state == "open":
            queryset = queryset.exclude(status=Status.CLOSED)
        elif state == "closed":
            queryset = queryset.filter(status=Status.CLOSED)
        elif state != "all":
            return RequestFailed({"reason": "state must be open, closed or all"})
        location_id = request.query_params.get("location")
        if location_id not in (None, ""):
            # The location's project: an escalation spans all its locations.
            try:
                location = ProgeoLocation.objects.using(DB).filter(pk=int(location_id)).first()
            except (TypeError, ValueError):
                return RequestFailed({"reason": "Invalid location"})
            if location is None:
                return RequestSuccess({"escalations": []})
            same_project = Q(location=location)
            if location.project_id is not None:
                same_project |= Q(project_id=location.project_id)
            queryset = queryset.filter(same_project)
        return RequestSuccess({"escalations": ProgeoEscalationSerializer(queryset, many=True).data})

    def create(self, request, *args, **kwargs):
        denied = self._denied(request)
        if denied:
            return denied
        data = request.data if hasattr(request.data, "get") else {}
        try:
            location = ProgeoLocation.objects.using(DB).filter(pk=int(data.get("location"))).first()
        except (TypeError, ValueError):
            return RequestFailed({"reason": "location required"})
        if location is None:
            return _failed("Location not found", 404)

        title = data.get("title")
        if not isinstance(title, str) or not title.strip():
            return RequestFailed({"reason": "title required"})
        title = title.strip()
        if len(title) > TITLE_MAX:
            return RequestFailed({"reason": f"title is limited to {TITLE_MAX} characters"})
        text, error = _text(request)
        if error:
            return error
        view_state, view_error = clean_view_state(data.get("view_state"))
        if view_error:
            return RequestFailed({"reason": view_error})

        assignee = None
        if data.get("assigned_to") not in (None, ""):
            try:
                assignee = _staff_users().filter(pk=int(data.get("assigned_to"))).first()
            except (TypeError, ValueError):
                assignee = None
            if assignee is None:
                return RequestFailed({"reason": "assigned_to must be a staff user"})

        open_escalations = ProgeoEscalation.objects.using(DB).exclude(status=Status.CLOSED)
        same_project = Q(location=location)
        if location.project_id is not None:
            same_project |= Q(project_id=location.project_id)
        existing = open_escalations.filter(same_project).first()
        if existing:
            return RequestFailed({"reason": "The project already has an open escalation", "id": existing.pk})

        try:
            with transaction.atomic(using=DB):
                escalation = ProgeoEscalation.objects.using(DB).create(
                    location=location,
                    project_id=location.project_id,
                    title=title,
                    assigned_to_id=assignee.pk if assignee else None,
                    created_by_id=request.user.pk,
                    view_state=view_state,
                )
                self._protocol(escalation, request, Kind.CREATED, text, {"title": title})
                if assignee:
                    self._protocol(escalation, request, Kind.ASSIGNED, "", {"from": None, "to": assignee.pk,
                                                                          "to_name": user_label(assignee)})
        except IntegrityError:
            # Opened at the same moment by someone else (the unique constraints).
            return RequestFailed({"reason": "The project already has an open escalation"})
        return self._detail(escalation)

    def retrieve(self, request, pk=None, *args, **kwargs):
        escalation, error = self._escalation(request, pk)
        if error:
            return error
        return self._detail(escalation)

    # ------------------------------------------------------------------ changes

    def _change(self, request, pk, apply):
        """Common frame of the changes: the open escalation, its optional
        message, `apply(escalation, text)` (returns an error response or
        None) and the updated detail - atomically."""
        escalation, error = self._escalation(request, pk)
        if error:
            return error
        if not escalation.is_open:
            return RequestFailed({"reason": "The escalation is closed"})
        text, error = _text(request)
        if error:
            return error
        with transaction.atomic(using=DB):
            error = apply(escalation, text)
            if error:
                transaction.set_rollback(True, using=DB)
                return error
            escalation.updated = timezone.now()
            escalation.save(using=DB)
        return self._detail(escalation)

    @staticmethod
    def _flag(request, field):
        """A boolean of the request body (true / "true" / 1)."""
        value = request.data.get(field) if hasattr(request.data, "get") else None
        return value is True or str(value).lower() in ("true", "1")

    @action(detail=True, url_path="comment", methods=["POST"])
    def comment(self, request, pk=None, *args, **kwargs):
        """{text, to_customer?} - to_customer (customer escalations only):
        the comment also goes to the requesting customers by mail and shows
        on their status page (helper/help_requests.py)."""
        to_customer = self._flag(request, "to_customer")
        sent = {}

        def apply(escalation, text):
            if not text:
                return RequestFailed({"reason": "text required"})
            if to_customer and not help_requests.is_customer_escalation(escalation):
                return RequestFailed({"reason": "Only an escalation from a customer can be answered to the customer"})
            self._protocol(escalation, request, Kind.COMMENT, text,
                           {help_requests.TO_CUSTOMER: True} if to_customer else None)
            if to_customer:
                sent.update(escalation=escalation, text=text)
            return None

        response = self._change(request, pk, apply)
        if sent and response.status_code == 200:
            help_requests.notify_customers(sent["escalation"], "reply", sent["text"])
        return response

    @action(detail=True, url_path="status", methods=["POST"])
    def set_status(self, request, pk=None, *args, **kwargs):
        def apply(escalation, text):
            status = request.data.get("status")
            # Closing has its own action (closed_at / closed_by).
            if status not in Status.values or status == Status.CLOSED:
                return RequestFailed({"reason": "Invalid status"})
            if status == escalation.status:
                return RequestFailed({"reason": "The escalation already has this status"})
            self._protocol(escalation, request, Kind.STATUS, text, {"from": escalation.status, "to": status})
            escalation.status = status
            return None

        return self._change(request, pk, apply)

    @action(detail=True, url_path="assign", methods=["POST"])
    def assign(self, request, pk=None, *args, **kwargs):
        def apply(escalation, text):
            raw = request.data.get("assigned_to")
            assignee = None
            if raw not in (None, ""):
                try:
                    assignee = _staff_users().filter(pk=int(raw)).first()
                except (TypeError, ValueError):
                    assignee = None
                if assignee is None:
                    return RequestFailed({"reason": "assigned_to must be a staff user"})
            if (assignee.pk if assignee else None) == escalation.assigned_to_id:
                return RequestFailed({"reason": "The escalation is already assigned to this user"})
            self._protocol(escalation, request, Kind.ASSIGNED, text, {
                "from": escalation.assigned_to_id,
                "from_name": user_label(escalation.assigned_to),
                "to": assignee.pk if assignee else None,
                "to_name": user_label(assignee),
            })
            escalation.assigned_to_id = assignee.pk if assignee else None
            return None

        return self._change(request, pk, apply)

    @action(detail=True, url_path="close", methods=["POST"])
    def close(self, request, pk=None, *args, **kwargs):
        """{text?} - required for a customer escalation: the closing text goes
        to the requesting customers by mail (helper/help_requests.py)."""
        sent = {}

        def apply(escalation, text):
            customer = help_requests.is_customer_escalation(escalation)
            if customer and not text:
                return RequestFailed({"reason": "A closing text is required - it is sent to the customer"})
            data = {"from": escalation.status, "to": Status.CLOSED}
            if customer:
                data[help_requests.TO_CUSTOMER] = True
                sent.update(escalation=escalation, text=text)
            self._protocol(escalation, request, Kind.CLOSED, text, data)
            escalation.status = Status.CLOSED
            escalation.closed_at = timezone.now()
            escalation.closed_by_id = request.user.pk
            return None

        response = self._change(request, pk, apply)
        if sent and response.status_code == 200:
            help_requests.notify_customers(sent["escalation"], "closed", sent["text"])
        return response

    @action(detail=False, url_path="staff", methods=["GET"])
    def staff(self, request, *args, **kwargs):
        denied = self._denied(request)
        if denied:
            return denied
        users = _staff_users().order_by("first_name", "last_name", "username")
        return RequestSuccess({"users": [{"id": user.pk, "name": user_label(user)} for user in users]})
