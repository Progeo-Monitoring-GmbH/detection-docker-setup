"""manage.py find_measure_overlaps: measurements of different devices of one
location that ran at the same time.

Devices of a location must not measure at the same time - their
measurements would overlap and disturb each other. A measurement ends at its
receive time (last_fetched) and lasts sensors / 16 * 3 s (a MUX board: 16
sensors, about 3 s - helper/device_overview.measure_seconds); only
measurements with sensor values count. The device overview shows the same
per location (MeasureTimeline); this command searches all of the stored data.

The receive time is the end only when the measurement was sent right away.
A controller that lost its connection sends its buffered measurements in one
go later - they arrive within a second and would all "overlap". Such a
measurement is "delayed": its receive delay (last_fetched - last_updated,
the device's clock) exceeds the device's usual one (its median - a clock
that runs off by a constant drops out) by more than DELAY_LIMIT. Overlaps
with a delayed measurement are counted apart and left out of the rest.

Per location with overlaps: how many measurements overlap, how long, since
and until when, which device pairs, and whether a pair overlaps at the same
minute of the hour again and again (both on one schedule - "systematic") or
now and then. Read-only.
"""
import json
import statistics
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta

from django.utils import timezone

from progeo.management.commands._base import BaseCommand

# A pair counts as systematic when at least this share of its overlaps falls
# on one minute of the hour (± 1) - and it has at least SYSTEMATIC_MIN of them.
SYSTEMATIC_SHARE = 0.5
SYSTEMATIC_MIN = 10
# More receive delay than the device's usual one (s): sent later, from a buffer.
DELAY_LIMIT = 60


def _iso(seconds):
    return datetime.fromtimestamp(seconds, tz=UTC).astimezone(timezone.get_current_timezone()).isoformat(
        timespec="seconds"
    )


def _minute_cluster(minutes):
    """(minute, share) of the minute of the hour (± 1, wrapping) most overlaps fall on."""
    counts = Counter(minutes)
    if not counts:
        return None, 0.0
    best = max(range(60), key=lambda minute: sum(counts[(minute + step) % 60] for step in (-1, 0, 1)))
    hits = sum(counts[(best + step) % 60] for step in (-1, 0, 1))
    return best, hits / len(minutes)


def delayed_flags(rows):
    """Per row (device_id, last_fetched, sensors, last_updated): whether it
    arrived later than its device usually sends (DELAY_LIMIT over the
    device's median receive delay). Without a device time: not delayed."""
    lags = defaultdict(list)
    for device_id, fetched, _sensors, updated in rows:
        if updated is not None:
            lags[device_id].append((fetched - updated).total_seconds())
    usual = {device_id: statistics.median(values) for device_id, values in lags.items()}
    return [
        updated is not None and (fetched - updated).total_seconds() - usual[device_id] > DELAY_LIMIT
        for device_id, fetched, _sensors, updated in rows
    ]


def location_overlaps(location, devices, rows, pad):
    """The overlaps of one location: `devices` {id: ProgeoDevice}, `rows`
    (device_id, last_fetched, sensors, last_updated). `pad`: seconds added
    to the start of each measurement (a receive delay); 0 = the formula alone."""
    from progeo.helper.device_overview import (
        device_label,
        device_model_of,
        measure_overlaps,
        measure_seconds,
        merged_seconds,
    )

    measurements = []
    for device_id, fetched, sensors, _updated in rows:
        end = fetched.timestamp()
        measurements.append((device_id, end - measure_seconds(sensors) - pad, end))
    delayed = delayed_flags(rows)
    per_device = Counter(device_id for device_id, _start, _end in measurements)
    all_pairs = measure_overlaps(measurements)
    # Buffered measurements sent in one go are no overlap in the field.
    pairs = [pair for pair in all_pairs if not (delayed[pair[2]] or delayed[pair[3]])]
    delayed_overlapping = {index for pair in all_pairs if delayed[pair[2]] or delayed[pair[3]]
                           for index in pair[2:]}

    overlapping = set()
    by_pair = defaultdict(list)
    months = Counter()
    for start, end, first, second in pairs:
        overlapping.update((first, second))
        key = tuple(sorted((measurements[first][0], measurements[second][0])))
        by_pair[key].append((start, end))
        months[_iso(start)[:7]] += 1
    overlapping_per_device = Counter(measurements[index][0] for index in overlapping)

    pair_rows = []
    for (device_a, device_b), spans in sorted(by_pair.items(), key=lambda item: -len(item[1])):
        minute, share = _minute_cluster([int(start // 60) % 60 for start, _end in spans])
        pair_rows.append({
            "devices": [device_label(devices[device_a]), device_label(devices[device_b])],
            "count": len(spans),
            "median_seconds": round(statistics.median(end - start for start, end in spans), 2),
            "first": _iso(min(start for start, _end in spans)),
            "last": _iso(max(start for start, _end in spans)),
            "minute": minute,
            "minute_share": round(share, 3),
            "systematic": len(spans) >= SYSTEMATIC_MIN and share >= SYSTEMATIC_SHARE,
        })

    return {
        "project_id": location.project_id if location else None,
        "location_id": location.pk if location else None,
        "location": (location.name if location else None) or "-",
        "devices": [
            {
                "id": device_id,
                "label": device_label(devices[device_id]),
                "model": device_model_of(devices[device_id]) or devices[device_id].type,
                "measurements": per_device[device_id],
                "overlapping": overlapping_per_device[device_id],
            }
            for device_id in sorted(per_device)
        ],
        "measurements": len(measurements),
        "delayed": sum(delayed),
        "overlapping": len(overlapping),
        "overlaps": len(pairs),
        "delayed_overlaps": len(all_pairs) - len(pairs),
        "delayed_overlapping": len(delayed_overlapping),
        "overlap_seconds": round(merged_seconds([(start, end) for start, end, _a, _b in pairs]), 1),
        "first": _iso(min(start for start, *_rest in pairs)) if pairs else None,
        "last": _iso(max(start for start, *_rest in pairs)) if pairs else None,
        "pairs": pair_rows,
        "months": dict(sorted(months.items())),
    }


def database_overlaps(db_name, since, pad):
    """The locations of `db_name` with at least two devices that measured
    (with sensor values) since `since` (None: ever), each with its overlaps
    (location_overlaps) - those without any too, for the totals."""
    from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoMeasurement

    devices = {device.pk: device for device in ProgeoDevice.objects.using(db_name).exclude(location_id=None)}
    by_location = defaultdict(list)
    for device in devices.values():
        by_location[device.location_id].append(device.pk)
    candidates = {location_id: ids for location_id, ids in by_location.items() if len(ids) > 1}
    if not candidates:
        return []
    locations = ProgeoLocation.objects.using(db_name).in_bulk(list(candidates))

    result = []
    for location_id, device_ids in candidates.items():
        measurements = ProgeoMeasurement.objects.using(db_name).filter(
            device_id__in=device_ids, eigenpotenzial__len__gt=0
        )
        if since is not None:
            measurements = measurements.filter(last_fetched__gte=since)
        rows = list(measurements.values_list(
            "device_id", "last_fetched", "eigenpotenzial__len", "last_updated"
        ).iterator(
            chunk_size=10000
        ))
        if len({row[0] for row in rows}) < 2:
            continue
        entry = location_overlaps(locations.get(location_id), devices, rows, pad)
        entry["db"] = db_name
        result.append(entry)
    return result


class Command(BaseCommand):
    help = (
        "Find measurements of different devices of one location that ran at the same time "
        "(end = receive time, duration = sensors / 16 * 3 s) in the stored data: per location how "
        "often, how long, which device pairs, and whether they overlap on a fixed schedule. "
        "Read-only.\n\n"
        "Examples:\n"
        "  python manage.py find_measure_overlaps\n"
        "  python manage.py find_measure_overlaps --days 365 --top 30\n"
        "  python manage.py find_measure_overlaps --db 4101 --json overlaps.json"
    )

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=0,
                            help="Only measurements of the last N days (default 0: all stored data).")
        parser.add_argument("--db", action="append", dest="dbs", default=None,
                            help="Only this database (repeatable). Default: every database with measurements "
                                 "except the demo database.")
        parser.add_argument("--pad", type=float, default=0.0,
                            help="Seconds added before each measurement (a receive delay; default 0).")
        parser.add_argument("--top", type=int, default=25, help="Locations listed (default 25).")
        parser.add_argument("--workers", type=int, default=6, help="Databases searched at once (default 6).")
        parser.add_argument("--json", dest="json_path", help="Also write the full result to this file.")

    def handle(self, *args, **options):
        from progeo.helper.basics import elog
        from progeo.helper.device_status_job import detailed_status_databases
        from progeo.helper.project_dbs import demo_alias, is_project_alias, map_databases, register_project_db

        since = timezone.now() - timedelta(days=options["days"]) if options["days"] > 0 else None
        if options["dbs"]:
            db_names = [register_project_db(name) if is_project_alias(name) else name for name in options["dbs"]]
        else:
            db_names = [name for name in detailed_status_databases() if name != demo_alias()]
        failed = []

        def work(db_name):
            try:
                return database_overlaps(db_name, since, options["pad"])
            except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
                elog(f"[find_measure_overlaps] db={db_name} failed: {exc}")
                failed.append(db_name)
                return []

        locations = [entry for entries in map_databases(work, db_names, workers=options["workers"])
                     for entry in entries]
        affected = sorted((entry for entry in locations if entry["overlaps"]),
                          key=lambda entry: (-entry["overlapping"], entry["db"]))
        summary = {
            "since": since.isoformat(timespec="seconds") if since else None,
            "pad_seconds": options["pad"],
            "databases": len(db_names),
            "failed": sorted(failed),
            "locations_checked": len(locations),
            "locations_affected": len(affected),
            "measurements_checked": sum(entry["measurements"] for entry in locations),
            "measurements_overlapping": sum(entry["overlapping"] for entry in locations),
            "overlaps": sum(entry["overlaps"] for entry in locations),
            "overlap_seconds": round(sum(entry["overlap_seconds"] for entry in locations), 1),
            "measurements_delayed": sum(entry["delayed"] for entry in locations),
            "delayed_overlaps": sum(entry["delayed_overlaps"] for entry in locations),
            "locations_only_delayed": sum(1 for entry in locations if entry["delayed_overlaps"] and not entry["overlaps"]),
            "systematic_pairs": sum(pair["systematic"] for entry in affected for pair in entry["pairs"]),
            "pairs": sum(len(entry["pairs"]) for entry in affected),
            "months": dict(sorted(sum((Counter(entry["months"]) for entry in affected), Counter()).items())),
        }

        if options["json_path"]:
            with open(options["json_path"], "w", encoding="utf-8") as handle:
                json.dump({"summary": summary, "locations": affected}, handle, indent=2, ensure_ascii=False)

        self._print(summary, affected[: options["top"]])

    def _print(self, summary, shown):
        share = (summary["measurements_overlapping"] / summary["measurements_checked"] * 100
                 if summary["measurements_checked"] else 0)
        self.stdout.write(
            f"Searched {summary['databases']} databases since {summary['since'] or 'the beginning'}: "
            f"{summary['locations_checked']} locations with 2+ measuring devices, "
            f"{summary['measurements_checked']} measurements."
        )
        for entry in shown:
            self.stdout.write(self.style.WARNING(
                f"\n{entry['db']}  {entry['project_id']}  {entry['location']}  -  "
                f"{entry['overlapping']} of {entry['measurements']} measurements overlap "
                f"({entry['overlapping'] / entry['measurements'] * 100:.1f} %), {entry['overlaps']} overlaps, "
                f"{entry['overlap_seconds']:.0f} s, {entry['first'][:10]} .. {entry['last'][:10]}"
            ))
            for pair in entry["pairs"][:5]:
                pattern = (f"systematic: {pair['minute_share'] * 100:.0f} % at minute {pair['minute']:02d}"
                           if pair["systematic"] else f"sporadic (at most {pair['minute_share'] * 100:.0f} % "
                                                      f"at one minute)")
                self.stdout.write(
                    f"    {pair['count']:>6}x  {pair['devices'][0]}  /  {pair['devices'][1]}  "
                    f"median {pair['median_seconds']} s  {pattern}"
                )
        for db_name in summary["failed"]:
            self.stdout.write(self.style.ERROR(f"failed: {db_name}"))
        self.stdout.write(
            f"\nLeft out: {summary['delayed_overlaps']} overlaps with a delayed (buffered) measurement "
            f"({summary['measurements_delayed']} delayed measurements; "
            f"{summary['locations_only_delayed']} locations had only such overlaps)."
        )
        line = (f"{summary['locations_affected']} of {summary['locations_checked']} locations affected, "
                f"{summary['measurements_overlapping']} of {summary['measurements_checked']} measurements "
                f"overlap ({share:.2f} %), {summary['systematic_pairs']} of {summary['pairs']} device pairs "
                f"systematic.")
        self.stdout.write(self.style.WARNING(line) if summary["locations_affected"] else self.style.SUCCESS(line))
