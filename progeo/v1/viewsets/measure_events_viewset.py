import secrets
import warnings
from datetime import date, datetime, timedelta

import numpy as np
from django.db.models import CharField, Count, F, Q, Value
from django.db.models.functions import MD5, Abs, Cast, Concat, Floor
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.measure_events import display
from progeo.helper.measure_events.climate import MAX_GAP_MIN
from progeo.helper.measure_events.params import CLASSES
from progeo.helper.measure_events.pipeline import sensor_evidence
from progeo.helper.measure_events.scan import line_of, plan_layout
from progeo.helper.measure_events.store import (
    FOUNDERS_KEY,
    MAX_REVIEW_SENSORS,
    create_manual_event,
    delete_events,
    events_db,
    load_climate,
    load_device_climate,
    load_device_series,
    save_review,
)
from progeo.helper.measure_events.training import EVALUATION_REVIEWERS
from progeo.helper.measure_events.training_stats import training_stats, with_evaluation
from progeo.helper.outdoor_climate import SOURCE as OUTDOOR_SOURCE
from progeo.tasks import run_measure_event_scan
from progeo.v1.models import (
    EventOrigin,
    ProgeoDevice,
    ProgeoLocation,
    ProgeoMeasureEvent,
    ProgeoMeasureEventIndex,
    ProgeoMeasureEventReview,
)
from progeo.v1.viewsets.base_viewsets import StandardResultsSetPagination

ORDERINGS = {"onset_at", "magnitude", "predicted_score", "review_count"}
ALLOWED_ORDERINGS = ORDERINGS | {f"-{name}" for name in ORDERINGS}
WINDOW_BEFORE = timedelta(days=3)
WINDOW_AFTER = timedelta(days=7)
# Index ids of one POST bulk-delete/.
MAX_BULK_DELETE = 1000
# Events one POST delete-matching/ deletes at most (more: 400, nothing deleted).
MAX_DELETE_MATCHING = 5000
# ?seed= of the random order: a non-negative integer of at most this many digits.
MAX_SEED_DIGITS = 18
# GET prompt/: the events of one request at most (the default: PROMPT_DEFAULT).
MAX_PROMPT_EVENTS = 3
PROMPT_DEFAULT = 3
# The class the prompt after the login asks about.
PROMPT_CLASS = "leak"
# GET timeline/: the longest period and the most events of one answer.
MAX_TIMELINE_SPAN = timedelta(days=400)
MAX_TIMELINE_EVENTS = 500


class MeasureEventPagination(StandardResultsSetPagination):
    """?page= and ?page_size= (25/50/100/200 on the page; at most 200)."""

    page_size = 50
    max_page_size = 200

    def get_page_number(self, request, paginator):
        """A page past the last one is the last one: the list shrank meanwhile
        (events rated or deleted) - no 404 for the page the reviewer is on."""
        number = super().get_page_number(request, paginator)
        if isinstance(number, str) and number.isascii() and number.isdigit() and len(number) < 10 \
                and int(number) > paginator.num_pages:
            return paginator.num_pages
        return number


def _require_reviewer(request):
    """None if the user may see and rate events (staff or superuser), else the failed response."""
    user = request.user
    if not user or not user.is_authenticated:
        return RequestFailed({"reason": "Authentication required"}, status=401)
    if not (user.is_staff or user.is_superuser):
        return RequestFailed({"reason": "Staff access required"}, status=403)
    return None


def _require_superuser(request):
    if not request.user.is_superuser:
        return RequestFailed({"reason": "Superuser access required"}, status=403)
    return None


def _iso(value):
    return value.isoformat() if value else None


def _index_row(row, user):
    mine = user.id in (row.reviewer_ids or [])
    return {
        "id": row.pk,
        "project_id": row.project_id,
        "event_id": row.event_id,
        "location_id": row.location_id,
        "location_name": row.location.name if row.location_id else None,
        "device_id": row.device_id,
        "device_label": row.device_label,
        "onset_at": _iso(row.onset_at),
        "sensor_count": row.sensor_count,
        "predicted": row.predicted,
        "predicted_score": row.predicted_score,
        "magnitude": row.magnitude,
        "complete": row.complete,
        "origin": row.origin,
        "review_count": row.review_count,
        # The others' ratings only after the own one, so they do not sway it.
        "mean_ratings": row.mean_ratings if mine else {},
        "reviewed_by_me": mine,
    }


def _reviews_of(db, event_id):
    """The event's review rows: by reviewer (newest change first), then by sensor (a whole-event one first)."""
    reviews = ProgeoMeasureEventReview.objects.using(db).filter(event_id=event_id).select_related("user")
    rows = list(reviews.order_by(F("sensor_order").asc(nulls_first=True), "pk"))
    newest = {}
    for review in rows:
        newest[review.user_id] = max(newest.get(review.user_id, review.updated_at), review.updated_at)
    return sorted(rows, key=lambda review: (-newest[review.user_id].timestamp(), review.user_id or 0))


def _review_row(review):
    return {
        "user": review.user.get_username() if review.user_id else None,
        # null: a review of the whole event (before the rating per sensor).
        "sensor_order": review.sensor_order,
        "ratings": review.ratings,
        "comment": review.comment,
        "updated_at": _iso(review.updated_at),
    }


def _is_day(value):
    """Whether the ISO value is a plain day (YYYY-MM-DD) without a time."""
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def _filtered(request):
    """(index rows matching the list's filters, None) - ?project, ?predicted,
    ?complete=1|0, ?origin=detected|manual, ?mine=unreviewed (default: not rated by the user) | all,
    ?search (location name, device label, project id) - or (None, the 400
    response). The list, the summary and delete-matching share them."""
    params = request.query_params
    rows = ProgeoMeasureEventIndex.objects.all()
    if params.get("project"):
        if not params["project"].isdecimal():
            return None, RequestFailed({"reason": "project: integer expected"})
        rows = rows.filter(project_id=int(params["project"]))
    if params.get("predicted"):
        rows = rows.filter(predicted=params["predicted"])
    if params.get("complete") in ("1", "0"):
        rows = rows.filter(complete=params["complete"] == "1")
    if params.get("origin"):
        if params["origin"] not in EventOrigin.values:
            return None, RequestFailed({"reason": "origin: detected or manual expected"})
        rows = rows.filter(origin=params["origin"])
    if params.get("mine", "unreviewed") != "all":
        rows = rows.filter(~Q(reviewer_ids__contains=[request.user.id]))
    search = (params.get("search") or "").strip()
    if search:
        match = Q(location__name__icontains=search) | Q(device_label__icontains=search)
        if search.isdecimal():
            match |= Q(project_id=int(search))
        rows = rows.filter(match)
    return rows, None


def _prompt_rows(user, count, seed):
    """Up to `count` rule "leak" events (PROMPT_CLASS) the user has not rated - the training
    queue of docs/specs/measure_events_nn.md until a model exists:

    1. one event of the evaluation set that still lacks reviewers (EVALUATION_REVIEWERS) - the
       fixed random sample the model is measured on;
    2. the rest from the other events: the fewest reviewers first, then the most uncertain rule
       score (the leak score nearest 0.5, in steps of 0.1), random within that (per request)."""
    rows = with_evaluation(
        ProgeoMeasureEventIndex.objects.filter(predicted=PROMPT_CLASS)
        .filter(~Q(reviewer_ids__contains=[user.id]))
        .select_related("location")
    ).annotate(shuffle=MD5(Concat(Value(f"{user.id}:{seed}:"), Cast("id", CharField()))))
    picked = list(rows.filter(evaluation=True, review_count__lt=EVALUATION_REVIEWERS)
                  .order_by("review_count", "shuffle", "id")[:1])
    rest = rows.filter(evaluation=False).annotate(
        uncertainty=Floor(Abs(F("predicted_score") - 0.5) * 10)
    ).order_by("review_count", "uncertainty", "shuffle", "id")
    picked += list(rest[:count - len(picked)])
    return picked


def _seed(raw):
    """?seed= as int (absent: 0) - ValueError: not a non-negative integer."""
    if raw is None or raw == "":
        return 0
    if not (raw.isascii() and raw.isdigit() and len(raw) <= MAX_SEED_DIGITS):
        raise ValueError(f"seed: non-negative integer of at most {MAX_SEED_DIGITS} digits expected")
    return int(raw)


def _naive_datetime(value, name):
    """A naive ISO datetime of the body - ValueError: missing, not ISO, or with a time zone."""
    if not isinstance(value, str) or not value:
        raise ValueError(f"{name}: ISO datetime expected")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        raise ValueError(f"{name}: ISO datetime expected") from None
    if parsed.tzinfo is not None:
        raise ValueError(f"{name}: naive ISO datetime expected (no time zone)")
    return parsed


# Largest id / sensor number a database integer column holds.
MAX_INT = 2**31 - 1


def _positive_int(value):
    """A positive JSON integer a database integer holds (bool is none)."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value <= MAX_INT


def _index_int(value):
    """A non-negative JSON integer a database integer holds (bool is none)."""
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MAX_INT


def _count(value):
    """A non-negative JSON integer (bool is no count), else None."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


# Odd data the numpy helpers may stumble over (store.REGION_ERRORS).
EVIDENCE_ERRORS = (ValueError, IndexError, ZeroDivisionError, FloatingPointError, np.linalg.LinAlgError)


def _evidence(ts, ep, wp, event):
    """pipeline.sensor_evidence of the event's pairs - all None where odd data
    breaks it: the detail shows the event anyway (no 500)."""
    try:
        with np.errstate(all="ignore"):
            return sensor_evidence(ts, ep, wp, event.onset_at, event.pair_indices)
    except EVIDENCE_ERRORS:
        return [dict.fromkeys(("rise", "noise", "founder_threshold", "recruit_threshold"))
                for _ in event.pair_indices]


def _visible_reviews(reviews, user_id):
    """The reviews `user_id` may see: their own, and the others' only of the
    sensors they rated themselves (so they do not sway a rating to come) - a
    whole-event review of theirs (sensor NULL) counts for every sensor;
    another's whole-event review once they rated any sensor."""
    mine = {review.sensor_order for review in reviews if review.user_id == user_id}
    if not mine:
        return []
    return [review for review in reviews if review.user_id == user_id or None in mine
            or review.sensor_order is None or review.sensor_order in mine]


def _number(value):
    """A finite number rounded like the series, else None."""
    return round(float(value), 3) if value is not None and np.isfinite(value) else None


def _score(event):
    """The score of the event's predicted class (0..1), None without a number."""
    value = (event.scores or {}).get(event.predicted)
    return _number(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _listed(array):
    return [None if np.isnan(v) else round(float(v), 3) for v in array]


def _coordinate(value):
    return None if value is None else round(float(value), 4)


def _plan_map(layout):
    """The device's measure points on its plan (scan.plan_layout) for the minimap - None without
    any: {"scaled": x/y are image pixels of the plan, true to scale (False: normalized, the
    plan's aspect unknown), "meters_per_pixel": the plan's calibration or None, "points":
    [{"sensor_order", "x", "y", "x_end", "y_end"}] - x_end/y_end the end of a dm band, else None;
    y grows downwards (image)}."""
    if not layout.points:
        return None
    return {
        "scaled": layout.scaled,
        "meters_per_pixel": layout.meters_per_pixel,
        "points": [{"sensor_order": order, "x": _coordinate(point.x), "y": _coordinate(point.y),
                    "x_end": _coordinate(point.x_end), "y_end": _coordinate(point.y_end)}
                   for order, point in sorted(layout.points.items())],
    }


def _series(db, event):
    """The window of the export, onset-3d .. onset+7d, at full resolution:
    every measurement of the device in it (display.py - not the detector's
    30-min cells, those left gaps for devices measuring less often or
    unevenly), with rows without values where the device was silent far longer
    than usual (display.gap_times: the lines break there) - the event's sensors, each with its role ("founder": its own
    edge or spike, "recruit": rising with them; None: not known - an older
    detector run or a region marked by hand), rise, noise and the threshold
    of its role (pipeline.sensor_evidence; None where unknown). available_sensors: the sensor numbers
    of the device as valid at the onset (sensor mapping) - what a region
    marked on the chart may take.
    temperature/humidity/dew_point: the outdoor climate at the location
    (store.load_climate, Open-Meteo as stored - never fetched here), hourly
    values interpolated at the measurements (display.at_times, samples up to
    climate.MAX_GAP_MIN apart); device_dew_point: the dew point of the
    device's own sensor (store.load_device_climate) at its readings; None
    where missing or implausible.
    climate_source: "open-meteo" when the window holds outdoor values, else None.
    Each sensor's name is its measure point's (None: unnamed), line the measuring line (MPLE)
    of a name "<MPLE>-<POS>" (None: not on one) - which sensors are wired together.
    plan: the device's measure points on its plan for the minimap (_plan_map) - None without any."""
    period = (event.onset_at - WINDOW_BEFORE, event.onset_at + WINDOW_AFTER)
    # With the lead before the window: the evidence (rise, noise) needs the baseline.
    ts, ep, wp = load_device_series(db, event.device, *period)
    # A margin on both sides: the first and last readings lie between hourly values too.
    margin = timedelta(minutes=MAX_GAP_MIN)
    climate_ts, temp, rh, dew = load_climate(db, event.device, period[0] - margin, period[1] + margin)
    device_ts, _, _, device_dew = load_device_climate(db, event.device, *period)

    sensor_map = event.device.sensor_map()
    pairs = max(ep.shape[1], event.device.sensor_count or 0)
    available = {}  # sensor_order -> 0-based pair index, at the onset
    for pair in range(pairs):
        order = sensor_map.order_of(pair, event.onset_at)
        if order is not None:
            available.setdefault(order, pair)

    shown = display.window_rows(ts, *period)
    times64, positions = display.gap_times(ts[shown])
    rows = len(times64)
    d_grid = display.spread(np.abs(wp[shown] - ep[shown]), positions, rows)
    ep_grid = display.spread(ep[shown], positions, rows)
    wp_grid = display.spread(wp[shown], positions, rows)
    if d_grid.shape[1]:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN rows (the gaps)
            mean = np.nanmean(d_grid, axis=1)
    else:
        mean = np.full(rows, np.nan)
    empty = np.full(rows, np.nan)
    # Why each sensor is in the event: founder (its own edge or spike) or recruit (rising with it,
    # store.FOUNDERS_KEY - None where not known), its rise, noise and the threshold of its role.
    # By pair: the pairs never move, the sensor numbers may (a merge).
    founders = (event.features or {}).get(FOUNDERS_KEY)
    evidence = _evidence(ts, ep, wp, event)
    layout = plan_layout(db, event.device)
    names = layout.names
    sensors = []
    for order, pair, why in zip(event.sensor_orders, event.pair_indices, evidence, strict=False):
        known = pair < d_grid.shape[1]
        role = None if not isinstance(founders, list) else "founder" if pair in founders else "recruit"
        threshold = {"founder": why["founder_threshold"], "recruit": why["recruit_threshold"]}.get(role)
        sensors.append({
            "sensor_order": order,
            "name": names.get(order),
            "line": line_of(names.get(order)),
            "role": role,
            "rise": _number(why["rise"]),
            "noise": _number(why["noise"]),
            "threshold": _number(threshold),
            "d": _listed(d_grid[:, pair] if known else empty),
            "ep": _listed(ep_grid[:, pair] if known else empty),
            "wp": _listed(wp_grid[:, pair] if known else empty),
        })
    outdoor = {
        name: display.at_times(climate_ts, values, times64, MAX_GAP_MIN)
        for name, values in (("temperature", temp), ("humidity", rh), ("dew_point", dew))
    }
    has_outdoor = any(np.isfinite(values).any() for values in outdoor.values())
    # The device's own climate: from the same readings - only at the very times (no gap bridged).
    device_dew_point = display.at_times(device_ts, device_dew, times64, 0)
    times = [time.isoformat() for time in times64.astype("datetime64[s]").astype(datetime)]
    return {"times": times, "sensors": sensors, "mean": _listed(mean), "available_sensors": sorted(available),
            **{name: _listed(values) for name, values in outdoor.items()},
            "device_dew_point": _listed(device_dew_point),
            "climate_source": OUTDOOR_SOURCE if has_outdoor else None,
            "plan": _plan_map(layout)}


class MeasureEventViewSet(viewsets.ViewSet):
    """Staff API of the measure events (disturbance vs. leak) - staff or superuser:

        GET  /v1/measure-events/                     list from the index, paginated (?page, ?page_size
                                                     up to 200, ?ordering or the random order of ?seed)
        GET  /v1/measure-events/summary/             {"total", "reviewed", "by_class"} for the same filters
        GET  /v1/measure-events/prompt/              ?count (1-3, default 3): rule "leak" events the user has not
                                                     rated, for the prompt after the login - {"events": [list
                                                     rows], "evaluation": [their ids in the evaluation set]}
                                                     (_prompt_rows: the training queue)
        GET  /v1/measure-events/training/            how far the training data has come: rated sensors per
                                                     class, the evaluation set, the reviewers' agreement and
                                                     the goals (training_stats)
        GET  /v1/measure-events/timeline/            ?location, ?from, ?to: the location's events in the
                                                     period (the Analyse page's frame slider)
        GET  /v1/measure-events/<index_id>/          event, own reviews (one per sensor), series (the
                                                     others' reviews only of the sensors I rated)
        POST /v1/measure-events/<index_id>/review/   {"ratings": {class: 0|25|50|75|100}, "comment", "sensor_orders":
                                                     [1-50 of the event's sensors]} - one review per sensor,
                                                     the same rating; a sensor rated again is replaced
                                                     (comment at most 2000 characters)
        POST /v1/measure-events/manual/              {"project_id", "device_id", "from", "to", and "sensor_orders"
                                                     or (exactly one of them) "pair_indices" (0-based, numbered as at "from")}:
                                                     a region marked by hand (naive ISO, 1 h - 14 days, 1-50
                                                     sensors) -> 201 with its list row (store.create_manual_event)
        POST /v1/measure-events/scan/                superuser: {"project_id", "from"?, "to"?, "full"?} -> queued;
                                                     a day as "to" includes the whole day
        DELETE /v1/measure-events/<index_id>/        superuser: delete the event (reviews too)
        POST /v1/measure-events/bulk-delete/         superuser: {"ids": [index ids]}, at most 1000
        POST /v1/measure-events/delete-matching/     superuser: the list's filters as query params,
                                                     {"confirm_count": n} - 409 unless n events match
                                                     (with the current "count"/"reviewed"), 400 over 5000
        The deletes answer {"deleted", "deleted_reviewed"} (store.delete_events).
    """

    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]
    lookup_field = "index_id"
    lookup_value_regex = r"\d+"

    def list(self, request, *args, **kwargs):
        if denied := _require_reviewer(request):
            return denied
        rows, failed = _filtered(request)
        if failed:
            return failed
        rows = rows.select_related("location")
        try:
            seed = _seed(request.query_params.get("seed"))
        except ValueError as exc:
            return RequestFailed({"reason": str(exc)})

        ordering = request.query_params.get("ordering")
        if ordering:
            if ordering not in ALLOWED_ORDERINGS:
                return RequestFailed({"reason": "Unknown ordering"})
            rows = rows.order_by(ordering, "id")
        else:
            # Random per user and seed, stable while paging: a hash of user,
            # seed and index id ("Random" on the page draws a new seed).
            rows = rows.annotate(
                shuffle=MD5(Concat(Value(f"{request.user.id}:{seed}:"), Cast("id", CharField())))
            ).order_by("review_count", "shuffle", "id")

        paginator = MeasureEventPagination()
        page = paginator.paginate_queryset(rows, request)
        return paginator.get_paginated_response([_index_row(row, request.user) for row in page])

    @action(detail=False, methods=["GET"], url_path="summary")
    def summary(self, request, *args, **kwargs):
        """The events matching the list's filters by predicted class (the page's
        pie chart leaves ?predicted out): {"total", "reviewed", "by_class"}."""
        if denied := _require_reviewer(request):
            return denied
        rows, failed = _filtered(request)
        if failed:
            return failed
        by_class, total, reviewed = dict.fromkeys(CLASSES, 0), 0, 0
        # One query: a count per class (GROUP BY predicted).
        for group in rows.order_by().values("predicted").annotate(
            events=Count("id"), reviewed=Count("id", filter=Q(review_count__gt=0))
        ):
            by_class[group["predicted"]] = group["events"]
            total += group["events"]
            reviewed += group["reviewed"]
        return RequestSuccess({"total": total, "reviewed": reviewed, "by_class": by_class})

    @action(detail=False, methods=["GET"], url_path="prompt")
    def prompt(self, request, *args, **kwargs):
        """The events the prompt after the login asks the reviewer to rate (_prompt_rows)."""
        if denied := _require_reviewer(request):
            return denied
        raw = request.query_params.get("count") or str(PROMPT_DEFAULT)
        if not (raw.isascii() and raw.isdigit() and 1 <= int(raw) <= MAX_PROMPT_EVENTS):
            return RequestFailed({"reason": f"count: 1 to {MAX_PROMPT_EVENTS} expected"})
        rows = _prompt_rows(request.user, int(raw), secrets.randbelow(10 ** MAX_SEED_DIGITS))
        return RequestSuccess({
            "events": [_index_row(row, request.user) for row in rows],
            "evaluation": [row.pk for row in rows if row.evaluation],
        })

    @action(detail=False, methods=["GET"], url_path="training")
    def training(self, request, *args, **kwargs):
        """The figures of the training data at the top of the page (training_stats)."""
        if denied := _require_reviewer(request):
            return denied
        return RequestSuccess(training_stats())

    @action(detail=False, methods=["GET"], url_path="timeline")
    def timeline(self, request, *args, **kwargs):
        """The events of a location's devices in a period (the Analyse page's
        frame slider): ?location, ?from, ?to (naive ISO). An event counts
        when it overlaps the period - its end, without one its peak, at or
        after "from". At most MAX_TIMELINE_EVENTS by onset, "truncated" when
        there were more."""
        if denied := _require_reviewer(request):
            return denied
        params = request.query_params
        raw = params.get("location") or ""
        if not (raw.isascii() and raw.isdigit() and len(raw) <= 10 and 0 < int(raw) <= MAX_INT):
            return RequestFailed({"reason": "location: positive integer expected"})
        try:
            start = _naive_datetime(params.get("from"), "from")
            end = _naive_datetime(params.get("to"), "to")
        except ValueError as exc:
            return RequestFailed({"reason": str(exc)})
        if end <= start or end - start > MAX_TIMELINE_SPAN:
            return RequestFailed({"reason": f"to must lie after from, at most {MAX_TIMELINE_SPAN.days} days"})
        project_id = ProgeoLocation.objects.filter(pk=int(raw)).values_list("project_id", flat=True).first()
        if project_id is None:
            return RequestFailed({"reason": "No such location"}, status=404)
        events = list(
            ProgeoMeasureEvent.objects.using(events_db(project_id))
            .filter(device__location_id=int(raw), onset_at__lte=end)
            .filter(Q(end_at__gte=start) | Q(end_at__isnull=True, peak_at__gte=start) | Q(onset_at__gte=start))
            .order_by("onset_at", "pk")[:MAX_TIMELINE_EVENTS + 1]
        )
        truncated = len(events) > MAX_TIMELINE_EVENTS
        events = events[:MAX_TIMELINE_EVENTS]
        # The index id opens the event on the staff page (none: not indexed yet).
        index_ids = dict(ProgeoMeasureEventIndex.objects.filter(
            project_id=project_id, event_id__in=[event.pk for event in events]
        ).values_list("event_id", "pk"))
        return RequestSuccess({
            "project_id": project_id,
            "truncated": truncated,
            "events": [{
                "id": index_ids.get(event.pk),
                "event_id": event.pk,
                "device_id": event.device_id,
                "onset_at": _iso(event.onset_at),
                "peak_at": _iso(event.peak_at),
                "end_at": _iso(event.end_at),
                "complete": event.complete,
                "predicted": event.predicted,
                "predicted_score": _score(event),
                "sensor_orders": event.sensor_orders,
                "origin": event.origin,
                "review_count": event.review_count,
            } for event in events],
        })

    def destroy(self, request, index_id=None, *args, **kwargs):
        """Superuser: delete the event (with its reviews) and its index row."""
        if denied := _require_reviewer(request) or _require_superuser(request):
            return denied
        rows = list(ProgeoMeasureEventIndex.objects.filter(pk=index_id))
        if not rows:
            return RequestFailed({"reason": "No such event"}, status=404)
        return RequestSuccess(delete_events(rows))

    @action(detail=False, methods=["POST"], url_path="bulk-delete")
    def bulk_delete(self, request, *args, **kwargs):
        """Superuser: {"ids": [index ids]} (at most MAX_BULK_DELETE) - unknown ids are skipped."""
        if denied := _require_reviewer(request) or _require_superuser(request):
            return denied
        ids = request.data.get("ids") if isinstance(request.data, dict) else None
        if not isinstance(ids, list) or not ids or not all(_count(value) for value in ids):
            return RequestFailed({"reason": "ids: non-empty list of positive integers expected"})
        if len(ids) > MAX_BULK_DELETE:
            return RequestFailed({"reason": f"ids: at most {MAX_BULK_DELETE} expected"})
        return RequestSuccess(delete_events(ProgeoMeasureEventIndex.objects.filter(pk__in=set(ids))))

    @action(detail=False, methods=["POST"], url_path="delete-matching")
    def delete_matching(self, request, *args, **kwargs):
        """Superuser: delete all events matching the list's filters (query
        params as the list) - only when {"confirm_count"} is their current
        number, else 409 and nothing deleted: a dialog opened before more
        events matched cannot delete more than it showed."""
        if denied := _require_reviewer(request) or _require_superuser(request):
            return denied
        rows, failed = _filtered(request)
        if failed:
            return failed
        confirm = _count(request.data.get("confirm_count")) if isinstance(request.data, dict) else None
        if confirm is None:
            return RequestFailed({"reason": "confirm_count: non-negative integer expected"})
        # Exactly the rows counted are deleted - events indexed after this are not.
        matching = list(rows.only("id", "project_id", "event_id", "review_count")[:MAX_DELETE_MATCHING + 1])
        if len(matching) > MAX_DELETE_MATCHING:
            # All or nothing: never a part of the filters' events.
            return RequestFailed({
                "reason": f"Too many matching events (more than {MAX_DELETE_MATCHING}) - narrow the filters",
            })
        if len(matching) != confirm:
            # The current numbers, so the dialog can ask again.
            return RequestFailed({
                "reason": "The number of matching events changed",
                "count": len(matching),
                "reviewed": sum(1 for row in matching if row.review_count > 0),
            }, status=409)
        return RequestSuccess(delete_events(matching))

    def retrieve(self, request, index_id=None, *args, **kwargs):
        if denied := _require_reviewer(request):
            return denied
        index = ProgeoMeasureEventIndex.objects.select_related("location").filter(pk=index_id).first()
        if index is None:
            return RequestFailed({"reason": "No such event"}, status=404)
        db = events_db(index.project_id)
        event = ProgeoMeasureEvent.objects.using(db).select_related("device", "created_by") \
            .filter(pk=index.event_id).first()
        if event is None:
            return RequestFailed({"reason": "No such event"}, status=404)
        series = _series(db, event)
        reviews = _reviews_of(db, event.pk)
        mine = [review for review in reviews if review.user_id == request.user.id]
        return RequestSuccess({
            "index": _index_row(index, request.user),
            "event": {
                "id": event.pk,
                "device_id": event.device_id,
                "onset_at": _iso(event.onset_at),
                "peak_at": _iso(event.peak_at),
                "end_at": _iso(event.end_at),
                "complete": event.complete,
                "sensor_orders": event.sensor_orders,
                "pair_indices": event.pair_indices,
                "features": event.features,
                "scores": event.scores,
                "predicted": event.predicted,
                "magnitude": event.magnitude,
                "detector_version": event.detector_version,
                "review_count": event.review_count,
                "origin": event.origin,
                "created_by": event.created_by.get_username() if event.created_by_id else None,
            },
            # The own ratings, one per sensor (sensor_order null: a whole-event review from before).
            "my_reviews": [_review_row(review) for review in mine],
            # The others' ratings only of the sensors rated by me, so they do not sway a rating.
            "reviews": [_review_row(review) for review in _visible_reviews(reviews, request.user.id)],
            "series": series,
        })

    @action(detail=True, methods=["POST"], url_path="review")
    def review(self, request, index_id=None, *args, **kwargs):
        if denied := _require_reviewer(request):
            return denied
        index = ProgeoMeasureEventIndex.objects.filter(pk=index_id).first()
        if index is None:
            return RequestFailed({"reason": "No such event"}, status=404)
        if not isinstance(request.data, dict):
            return RequestFailed({"reason": "JSON object expected"})
        ratings = request.data.get("ratings")
        if not isinstance(ratings, dict):
            return RequestFailed({"reason": "ratings: {class: level} expected"})
        sensor_orders = request.data.get("sensor_orders")
        if not isinstance(sensor_orders, list) or not all(_positive_int(order) for order in sensor_orders):
            return RequestFailed({"reason": "sensor_orders: list of positive integers expected"})
        if not 1 <= len(sensor_orders) <= MAX_REVIEW_SENSORS:
            return RequestFailed({"reason": f"sensor_orders: 1 to {MAX_REVIEW_SENSORS} sensors expected"})
        db = events_db(index.project_id)
        event = ProgeoMeasureEvent.objects.using(db).filter(pk=index.event_id).first()
        if event is None:
            return RequestFailed({"reason": "No such event"}, status=404)
        try:
            # The sensors are checked against the event's (locked) sensors there: ValueError.
            save_review(db, event, request.user, ratings, str(request.data.get("comment") or ""),
                        sensor_orders=sensor_orders)
        except ProgeoMeasureEvent.DoesNotExist:
            # A search run deleted the (unreviewed) event between the lookup and the save.
            return RequestFailed({"reason": "Event no longer exists (removed by a search run)"}, status=404)
        except ValueError as exc:
            return RequestFailed({"reason": str(exc)})
        # By event: an index row dropped and re-written meanwhile has a new pk.
        index = ProgeoMeasureEventIndex.objects.select_related("location").filter(
            project_id=index.project_id, event_id=event.pk
        ).first() or index
        reviews = _reviews_of(db, event.pk)
        return RequestSuccess({
            **_index_row(index, request.user),
            "reviews": [_review_row(review) for review in _visible_reviews(reviews, request.user.id)],
            "my_reviews": [_review_row(review) for review in reviews if review.user_id == request.user.id],
        })

    @action(detail=False, methods=["POST"], url_path="manual")
    def manual(self, request, *args, **kwargs):
        """A region marked by a reviewer (staff or superuser) - rated like any event afterwards."""
        if denied := _require_reviewer(request):
            return denied
        if not isinstance(request.data, dict):
            return RequestFailed({"reason": "JSON object expected"})
        project_id, device_id = request.data.get("project_id"), request.data.get("device_id")
        if not _positive_int(project_id):
            return RequestFailed({"reason": "project_id: positive integer expected"})
        if not _positive_int(device_id):
            return RequestFailed({"reason": "device_id: positive integer expected"})
        try:
            start = _naive_datetime(request.data.get("from"), "from")
            end = _naive_datetime(request.data.get("to"), "to")
        except ValueError as exc:
            return RequestFailed({"reason": str(exc)})
        # Exactly one: the sensor numbers, or the pairs (Analyse page) - numbered as at "from".
        sensor_orders, pair_indices = request.data.get("sensor_orders"), request.data.get("pair_indices")
        if (sensor_orders is None) == (pair_indices is None):
            return RequestFailed({"reason": "either sensor_orders or pair_indices expected"})
        if sensor_orders is not None and (
            not isinstance(sensor_orders, list) or not all(_positive_int(order) for order in sensor_orders)
        ):
            return RequestFailed({"reason": "sensor_orders: list of positive integers expected"})
        if pair_indices is not None and (
            not isinstance(pair_indices, list) or not all(_index_int(pair) for pair in pair_indices)
        ):
            return RequestFailed({"reason": "pair_indices: list of non-negative integers expected"})
        db = events_db(project_id)
        device = ProgeoDevice.objects.using(db).filter(pk=device_id, location__project_id=project_id).first()
        if device is None:
            return RequestFailed({"reason": "No such device in this project"}, status=404)
        try:
            event = create_manual_event(db, device, start, end, sensor_orders, request.user,
                                        pair_indices=pair_indices)
        except ValueError as exc:
            return RequestFailed({"reason": str(exc)})
        index = ProgeoMeasureEventIndex.objects.select_related("location").filter(
            project_id=project_id, event_id=event.pk
        ).first()
        if index is None:
            # Indexed as another project (the device's location changed meanwhile): not left behind,
            # a retry would duplicate it (an index row of the other project: rebuild_index drops it).
            ProgeoMeasureEvent.objects.using(db).filter(pk=event.pk).delete()
            return RequestFailed({"reason": "The device's project changed meanwhile - nothing saved"}, status=409)
        return Response({**_index_row(index, request.user), "success": True}, status=201)

    @action(detail=False, methods=["POST"], url_path="scan")
    def scan(self, request, *args, **kwargs):
        if denied := _require_reviewer(request) or _require_superuser(request):
            return denied
        if not isinstance(request.data, dict):
            return RequestFailed({"reason": "JSON object expected"})
        project_id = request.data.get("project_id")
        if isinstance(project_id, bool) or not isinstance(project_id, int) or project_id <= 0:
            return RequestFailed({"reason": "project_id: positive integer expected"})
        start, end = request.data.get("from") or None, request.data.get("to") or None
        try:
            for value in (start, end):
                if value is not None and datetime.fromisoformat(value).tzinfo is not None:
                    return RequestFailed({"reason": "from/to: naive ISO date expected (no time zone)"})
        except (TypeError, ValueError):
            return RequestFailed({"reason": "from/to: ISO date expected"})
        if end is not None and _is_day(end):
            # A day as "to" includes the whole day, like the command's --to.
            end = (datetime.fromisoformat(end) + timedelta(days=1) - timedelta(microseconds=1)).isoformat()
        # Without "from" a scan goes on from the last one (scan.incremental_start); "full": the whole history.
        full = request.data.get("full", False)
        if not isinstance(full, bool):
            return RequestFailed({"reason": "full: true or false expected"})
        if full and start is not None:
            return RequestFailed({"reason": "full and from exclude each other"})
        run_measure_event_scan.delay(project_id, start, end, request.user.id, full)
        return Response({"success": True, "queued": True}, status=202)
