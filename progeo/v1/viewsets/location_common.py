"""What the location viewset and its mixins share: reading the period of a
request (?days=, ?to=), loading measurements without their payload, the
location's serializer data and the Lageplan an edit works on."""
from datetime import timedelta

from django.conf import settings
from django.utils import timezone

from progeo.helper.basics import RequestError
from progeo.helper.project_dbs import split_enabled
from progeo.helper.request_params import int_param
from progeo.v1.models import ProgeoLageplan, ProgeoMeasurement
from progeo.v1.serializers import LocationSerializer, prepare_locations
from progeo.v1.viewsets.alarm_viewset import MAX_HISTORY_DAYS


def as_bool(value) -> bool:
    """Request flag -> bool; "false"/"0"/"off" are False (bool("false") is True)."""
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in ("1", "true", "yes", "on"):
            return True
        if normalized in ("", "0", "false", "no", "off"):
            return False
        raise ValueError(f"not a boolean: {value!r}")
    return bool(value)


def target_lageplan(db_name, location, lageplan_id):
    """The Lageplan an edit of the location works on: the one with
    `lageplan_id` (the wizard's pick), else the active one (same choice as
    the status view). RequestError without it."""
    lageplans = ProgeoLageplan.objects.using(db_name).filter(location=location)
    if lageplan_id not in (None, ""):
        try:
            lageplan = lageplans.filter(pk=int(lageplan_id)).first()
        except (TypeError, ValueError):
            raise RequestError("Invalid lageplan_id") from None
        if not lageplan:
            raise RequestError("Lageplan not found for this location")
        return lageplan
    lageplan = lageplans.order_by(*ProgeoLageplan.ORDER).first()
    if not lageplan:
        raise RequestError("No Lageplan uploaded for this location")
    return lageplan


def window_days(request):
    """?days=N (the Analyse tab's "last 24 h / 7 / 30 days"), clamped to
    1..MAX_HISTORY_DAYS; None without it. RequestError if not an integer."""
    return int_param(request.query_params, "days", minimum=1, maximum=MAX_HISTORY_DAYS)


def days_window(days, until):
    """(from, to) of ?days=N: the N days up to ?to= (the Analyse tab's
    comparison with the past), else up to now (to: None)."""
    end = db_datetime(until) if until else None
    return (end or timezone.now()) - timedelta(days=days), end


def db_datetime(value):
    """`value` as the database compares it: aware with USE_TZ, else naive
    local time (the browser sends UTC, the production settings run without
    time zones)."""
    if value is None:
        return None
    if settings.USE_TZ:
        return value if timezone.is_aware(value) else timezone.make_aware(value)
    return timezone.make_naive(value) if timezone.is_aware(value) else value


def lean(measurements):
    """The measurements of the queryset `measurements` as a list, for views
    that read their sample values only: without raw_data (the device's
    payload - a few hundred bytes per measurement, 10 kB in some projects),
    which the samples come from just where no potentials are stored (a
    measurement being ingested, old imports). Those get theirs in one more
    query - never one per measurement."""
    rows = list(measurements.defer("raw_data"))
    bare = [row for row in rows if row.eigenpotenzial is None or row.wirkpotenzial is None]
    if bare:
        payloads = dict(
            ProgeoMeasurement.objects.using(measurements.db)
            .filter(pk__in=[row.pk for row in bare])
            .values_list("pk", "raw_data")
        )
        for row in bare:
            row.raw_data = payloads.get(row.pk, {})
    return rows


def location_data(location, account, request=None):
    """LocationSerializer data of one location. With the split on, its
    lageplans come from the location's project database - the serializer
    would load them through the router, i.e. from "default". `request`:
    whose fields (customer_project_nr only for staff / customer admins)."""
    if split_enabled():
        location = prepare_locations([location], account, stats=False)[0]
    return LocationSerializer(location, context={"request": request}).data
