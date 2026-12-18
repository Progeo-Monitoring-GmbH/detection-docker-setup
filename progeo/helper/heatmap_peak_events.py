"""Heatmap maxima that stand out become measure events (origin "heatmap",
measure_events/store.save_heatmap_event) - the staff rate them like the
detected ones.

A maximum stands out (conspicuous) when it lies Z_MIN robust standard
deviations above the field's median (its `z`, heatmap_peaks.peaks_at) and
not at the field's edge. A track that stood out in STREAK_MIN snapshots in
a row (24 h at 6-hour blocks) starts an episode: one event from the frame
start of its first conspicuous snapshot to the current one, on the
maximum's measure point and the points around it it sees (a point spacing
away at most, along a line inside the heat limitations - Field.sees),
measured by the same device. The event follows the episode snapshot by
snapshot and is complete at the first snapshot where the track doesn't
stand out (or is gone). Chosen with the user on project 7066 (December
2026): z >= 4 for 24 h marked exactly its one robust hot spot.

The peaks of a snapshot carry the state: "streak" (conspicuous snapshots
in a row up to this one, 0 = not conspicuous), "episode_from" (the frame
start the episode's event begins at) and "event" (its pk).
"""
import math

from progeo.helper.basics import wlog
from progeo.helper.heatmap_slices import from_ms

Z_MIN = 4.0
STREAK_MIN = 4
TAG = "[heatmap peaks]"


def conspicuous(peak):
    z = peak.get("z")
    return z is not None and z >= Z_MIN and not peak.get("edge")


def mark_streaks(peaks, previous, frame_from):
    """Sets "streak", "episode_from" and the continued "event" on `peaks`
    from the snapshot right before (`previous`: its peaks, [] for none);
    `frame_from`: epoch ms of this snapshot's oldest run."""
    before = {peak.get("track"): peak for peak in previous}
    for peak in peaks:
        last = before.get(peak.get("track"))
        going_on = last is not None and last.get("streak", 0) > 0
        if not conspicuous(peak):
            peak["streak"] = 0
            continue
        peak["streak"] = last["streak"] + 1 if going_on else 1
        peak["episode_from"] = last["episode_from"] if going_on else frame_from
        if going_on and last.get("event"):
            peak["event"] = last["event"]


def event_sensors(peak, field, points, devices, limit=50):
    """The measure points (sensor numbers) of the event of `peak`: its own
    one first, then the others the maximum sees within a point spacing,
    nearest first - all measured by the device of its own one."""
    device = devices.get(peak["sensor"])
    near = []
    for point in points:
        d = math.hypot(point["x_m"] - peak["x_m"], point["y_m"] - peak["y_m"])
        if point["nr"] != peak["sensor"] and d <= field.spacing and devices.get(point["nr"]) == device \
                and field.sees((peak["x_m"], peak["y_m"]), (point["x_m"], point["y_m"])):
            near.append((d, point["nr"]))
    return [peak["sensor"], *(nr for _d, nr in sorted(near))][:limit]


def _reusable(db, device, start, end, sensor):
    """A heatmap event of `device` on `sensor` overlapping [start, end] - one
    kept through a rebuild (reviewed) is continued, not made twice."""
    from progeo.v1.models import ProgeoMeasureEvent
    from progeo.v1.models.measure_events import EventOrigin

    return (ProgeoMeasureEvent.objects.using(db)
            .filter(device_id=device.pk, origin=EventOrigin.HEATMAP, sensor_orders__contains=[sensor],
                    onset_at__lte=end, end_at__gte=start)
            .order_by("pk").first())


def record_events(db, at, peaks, previous, previous_at, field, points, devices):
    """Creates, follows and completes the events of a snapshot at `at`
    (its `peaks` after mark_streaks; `previous` / `previous_at`: the snapshot
    right before). `points`: the plan's points with a value, `devices`:
    {sensor: device pk}. Sets "event" on the peaks. Returns {"created",
    "followed", "completed", "failed"}. A failing event (no measurements of
    its sensors, ...) is logged and left out."""
    from progeo.helper.measure_events.store import save_heatmap_event
    from progeo.v1.models import ProgeoDevice, ProgeoMeasureEvent

    counts = {"created": 0, "followed": 0, "completed": 0, "failed": 0}
    going_on = set()
    for peak in peaks:
        if peak.get("streak", 0) < STREAK_MIN or peak.get("sensor") is None or peak["sensor"] not in devices:
            continue
        try:
            event = None
            if peak.get("event"):
                event = ProgeoMeasureEvent.objects.using(db).filter(pk=peak["event"]).first()
            device = ProgeoDevice.objects.using(db).get(pk=event.device_id if event else devices[peak["sensor"]])
            start = from_ms(peak["episode_from"])
            if event is None:
                event = _reusable(db, device, start, at, peak["sensor"])
            created = event is None
            event = save_heatmap_event(db, device, start, at, event_sensors(peak, field, points, devices),
                                       event=event)
        except (ValueError, ProgeoDevice.DoesNotExist) as error:
            wlog(f"{TAG} event of track {peak.get('track')} at {at} not saved: {error}", tag=TAG)
            counts["failed"] += 1
            continue
        peak["event"] = event.pk
        going_on.add(event.pk)
        counts["created" if created else "followed"] += 1
    for last in previous:
        if not last.get("event") or last["event"] in going_on:
            continue
        event = ProgeoMeasureEvent.objects.using(db).filter(pk=last["event"]).first()
        if event is None or event.complete:
            continue
        try:
            device = ProgeoDevice.objects.using(db).get(pk=event.device_id)
            save_heatmap_event(db, device, from_ms(last["episode_from"]), previous_at, [], event=event, complete=True)
            counts["completed"] += 1
        except (ValueError, ProgeoDevice.DoesNotExist) as error:
            wlog(f"{TAG} event {event.pk} not completed: {error}", tag=TAG)
            counts["failed"] += 1
    return counts


def drop_events(db, project_id, snapshots):
    """Deletes the unreviewed heatmap events of `snapshots` (rows about to be
    rebuilt) with their index rows; reviewed ones stay (and are continued,
    _reusable). Returns how many were deleted."""
    from progeo.helper.measure_events.store import drop_index
    from progeo.v1.models import ProgeoMeasureEvent, ProgeoMeasureEventReview
    from progeo.v1.models.measure_events import EventOrigin

    ids = {peak["event"] for row in snapshots for peak in row.peaks if peak.get("event")}
    if not ids:
        return 0
    events = ProgeoMeasureEvent.objects.using(db).filter(pk__in=ids, origin=EventOrigin.HEATMAP, review_count=0)
    reviewed = set(ProgeoMeasureEventReview.objects.using(db).filter(event_id__in=ids).values_list("event_id", flat=True))
    doomed = [pk for pk in events.values_list("pk", flat=True) if pk not in reviewed]
    ProgeoMeasureEvent.objects.using(db).filter(pk__in=doomed).delete()
    if project_id is not None:
        drop_index(project_id, doomed)
    return len(doomed)

