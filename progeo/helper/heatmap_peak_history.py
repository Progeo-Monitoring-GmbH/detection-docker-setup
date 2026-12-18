"""The stored history of the heatmap v2 maxima (ProgeoHeatmapPeaks): every
calibrated plan of every surface location, one snapshot per BLOCK_HOURS
block of local time - the frame at the block's last run, under the
REFERENCE configuration (heatmap_peaks.py), with the maxima's tracks.

The task update_heatmap_peaks runs after each block (celery.py) and only
adds the blocks after a plan's newest snapshot: a block's last run is final
once the block is over (runs are ordered by their receive time). A plan
without a snapshot of its current config_hash starts INITIAL_DAYS back;
further back with `manage.py heatmap_peaks --days N --rebuild`.
"""
from datetime import datetime, timedelta

from django.conf import settings
from django.utils import timezone

from progeo.helper.heatmap_peak_events import drop_events, mark_streaks, record_events
from progeo.helper.heatmap_peaks import REFERENCE, TRACK_GAP, PeakError, assign_tracks, peaks_at, plan_context
from progeo.helper.heatmap_slices import SURFACE_TYPES, from_ms, location_devices

BLOCK_HOURS = 6
INITIAL_DAYS = 2


def local(when):
    """A database time as naive local time (TIME_ZONE)."""
    if timezone.is_aware(when):
        return timezone.localtime(when).replace(tzinfo=None)
    return when


def db_time(naive_local):
    """Naive local time as the database compares it."""
    return timezone.make_aware(naive_local) if settings.USE_TZ else naive_local


def block_start(when):
    when = local(when)
    return when.replace(hour=when.hour - when.hour % BLOCK_HOURS, minute=0, second=0, microsecond=0)


def completed_until(now=None):
    """The start of the running block - every block before it is over."""
    return block_start(now or datetime.now(timezone.get_default_timezone()))


def snapshot_times(queryset, devices, after, until):
    """The last run (its database time) of every block with runs in
    (after, until) - `after` None: from the first run. Ascending."""
    runs = queryset.filter(device_id__in=list(devices), last_fetched__lt=db_time(until))
    if after is not None:
        runs = runs.filter(last_fetched__gt=after)
    last = {}
    for when in runs.values_list("last_fetched", flat=True):
        key = block_start(when)
        if key not in last or when > last[key]:
            last[key] = when
    return [last[key] for key in sorted(last)]


def update_plan(location, db_name, plan, queryset, account=None, now=None, days=None, rebuild=False,
                config=REFERENCE):
    """Adds the missing snapshots of `plan` and records the measure events of
    the maxima that stand out (heatmap_peak_events): {"plan", "added",
    "skipped", "reason", "events"}. `days`: start that far back when there is
    no snapshot of the current configuration yet (default INITIAL_DAYS); with
    `rebuild` the plan's snapshots of that configuration in those days are
    computed anew - their unreviewed events with them."""
    from progeo.v1.models import ProgeoHeatmapPeaks

    answer = {"plan": plan.pk, "added": 0, "skipped": 0, "reason": None,
              "events": {"created": 0, "followed": 0, "completed": 0, "failed": 0}}
    try:
        context = plan_context(location, db_name, plan, queryset, account, config)
    except PeakError as error:
        answer["reason"] = error.code
        return answer
    until = completed_until(now)
    start = db_time(until - timedelta(days=days or INITIAL_DAYS))
    history = ProgeoHeatmapPeaks.objects.using(db_name).filter(lageplan=plan, config_hash=context.hash)
    if rebuild:
        doomed = history.filter(at__gte=start)
        drop_events(db_name, location.project_id, list(doomed))
        doomed.delete()
    newest = history.order_by("-at").first()
    after = newest.at if newest else start
    times = snapshot_times(queryset, location_devices(location, db_name), after, until)
    if not times:
        return answer
    previous = list(history.filter(at__lt=times[0]).order_by("-at")[:TRACK_GAP])
    recent = [row.peaks for row in previous]
    counter = previous[0].tracks if previous else 0
    previous_at = previous[0].at if previous else None
    for at in times:
        try:
            result, field = peaks_at(context, at)
        except PeakError as error:
            answer["skipped"] += 1
            answer["reason"] = error.code
            continue
        counter = assign_tracks(result["peaks"], recent, field, counter)
        frame = result["frame"]
        last = recent[0] if recent else []
        mark_streaks(result["peaks"], last, frame["from"])
        counts = record_events(db_name, at, result["peaks"], last, previous_at, field, result["points"],
                               result["devices"])
        for key, value in counts.items():
            answer["events"][key] += value
        ProgeoHeatmapPeaks.objects.using(db_name).create(
            # By id: the location comes from "default" - an instance would ask the router (split: a warning).
            location_id=location.pk, lageplan_id=plan.pk, at=at, runs=frame["runs"],
            since=from_ms(frame["from"]) if frame["from"] is not None else at,
            config_hash=result["config_hash"], algo_version=result["algo_version"], config=result["config"],
            unit=frame["unit"], spacing=result["spacing"], notes=result["notes"], peaks=result["peaks"],
            tracks=counter,
        )
        recent = [result["peaks"], *recent][:TRACK_GAP]
        previous_at = at
        answer["added"] += 1
    return answer


def surface_locations(location_id=None):
    """[(location, database of its project rows)] of every surface location
    (SURFACE_TYPES) that isn't a merged part - in every location database."""
    from progeo.helper.location_access import location_databases
    from progeo.helper.project_dbs import location_db
    from progeo.v1.models import ProgeoLocation

    found = []
    for source in location_databases():
        locations = ProgeoLocation.objects.using(source).filter(
            project_type__in=SURFACE_TYPES, merged_at__isnull=True
        ).select_related("account")
        if location_id is not None:
            locations = locations.filter(pk=location_id)
        found += [(location, location_db(location, location.account)) for location in locations.order_by("pk")]
    return found


def update_all(location_id=None, days=None, rebuild=False, now=None):
    """update_plan for every plan of every surface_locations(): {"locations",
    "plans", "added", "skipped", "failed"}. One location failing does not
    stop the others."""
    from progeo.helper.basics import elog, ilog
    from progeo.helper.project_dbs import is_project_alias, release_connection
    from progeo.v1.models import ProgeoLageplan, ProgeoMeasurement

    totals = {"locations": 0, "plans": 0, "added": 0, "skipped": 0, "failed": [],
              "events": {"created": 0, "followed": 0, "completed": 0, "failed": 0}}
    for location, db_name in surface_locations(location_id):
        try:
            queryset = ProgeoMeasurement.for_account(location.account, using=db_name).filter(device__location=location)
            for plan in ProgeoLageplan.objects.using(db_name).filter(location=location).order_by(*ProgeoLageplan.ORDER):
                answer = update_plan(location, db_name, plan, queryset, now=now, days=days, rebuild=rebuild)
                totals["plans"] += 1
                totals["added"] += answer["added"]
                totals["skipped"] += answer["skipped"]
                for key, value in answer["events"].items():
                    totals["events"][key] += value
            totals["locations"] += 1
        except Exception as exc:  # noqa: BLE001 - see docstring
            elog(f"[heatmap peaks] location={location.pk} db={db_name} failed: {exc!r}")
            totals["failed"].append(location.pk)
        finally:
            if is_project_alias(db_name):
                # ~1000 project databases: an open connection each exceeds max_connections.
                release_connection(db_name)
    ilog(f"[heatmap peaks] {totals['locations']} location(s), {totals['plans']} plan(s): "
         f"{totals['added']} snapshot(s) added, {totals['skipped']} skipped, events {totals['events']}, "
         f"failed: {totals['failed'] or 'none'}")
    return totals
