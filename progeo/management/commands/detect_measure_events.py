import time
from argparse import ArgumentTypeError
from datetime import datetime, timedelta

from django.contrib.auth.models import User
from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS

from progeo.helper.basics import elog, wlog
from progeo.helper.device_overview import device_model_of
from progeo.helper.measure_events.params import CLASSES
from progeo.helper.measure_events.scan import ScanError, run_scan
from progeo.helper.measure_events.store import TAG, events_db
from progeo.helper.project_dbs import release_connection, split_enabled
from progeo.management.commands._base import BaseCommand
from progeo.v1.models import ProgeoDevice, ProgeoLocation


def _day(value):
    try:
        return datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ArgumentTypeError(f"not a date (YYYY-MM-DD): {value}") from exc


def _stamp(value):
    return value.strftime("%d.%m.%Y %H:%M")


def _span_text(span):
    if not span or span["from"] is None:
        return "keine Daten"
    return f"{_stamp(span['from'])} – {_stamp(span['to'])}"


def pair_projects():
    """Sorted project ids (default database) with at least one pair device
    (is_pair_device: no smartex io, no IMEI); locations without project id left out."""
    pair_types = [ProgeoDevice.DeviceType.SMARTEX_IO, ProgeoDevice.DeviceType.IMEI]
    if not split_enabled():
        return sorted(ProgeoDevice.objects.using(DEFAULT_DB_ALIAS)
                      .filter(location__project_id__isnull=False).exclude(type__in=pair_types)
                      .values_list("location__project_id", flat=True).distinct())
    # Devices live in the project databases: candidates by the locations, checked there.
    candidates = (ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(project_id__isnull=False)
                  .values_list("project_id", flat=True).distinct().order_by("project_id"))
    found = []
    for project in candidates:
        db = events_db(project)
        try:
            if ProgeoDevice.objects.using(db).filter(location__project_id=project).exclude(type__in=pair_types).exists():
                found.append(project)
        finally:
            release_connection(db)
    return found


class Command(BaseCommand):
    help = (
        "Search the measurement series (EP/WP without disturbance profile) of a project's devices for\n"
        "measure events - leak, step, box, spike, overlay, corrupt data - and save them for the staff\n"
        "review (helper/measure_events/scan.py). A re-run updates the events found before; reviewed events\n"
        "are never deleted or moved. smartex io and IMEI devices are skipped.\n"
        "Without --from a device is scanned from the end of its last successful scan on (minus the last\n"
        "days, judged again with the new data); --full scans the whole history - done automatically\n"
        "after a detector change (DETECTOR_VERSION). Long histories are read in monthly windows.\n"
        "The outdoor climate (Open-Meteo, at the location's coordinates) is read only around the events\n"
        "found, the days a location is missing - stored, and only with an Open-Meteo API key;\n"
        "--dry-run never asks Open-Meteo, it uses the stored rows.\n"
        "Regular runs belong on a dedicated celery queue with concurrency 1 (e.g. a worker started with\n"
        "-Q measure_events -c 1), with --pause, so a scan never crowds out the measurement intake.\n\n"
        "Examples:\n"
        "  python manage.py detect_measure_events 5968 --dry-run\n"
        "  python manage.py detect_measure_events 5968 --device 812 --from 2026-08-01 --to 2026-11-30\n"
        "  python manage.py detect_measure_events 5838 --include-archived --user USERNAME\n"
        "  python manage.py detect_measure_events 5968 --full\n"
        "  python manage.py detect_measure_events --all --dry-run\n"
        "  python manage.py detect_measure_events --all --pause 5"
    )

    def add_arguments(self, parser):
        parser.add_argument("project_id", type=int, nargs="?", default=None,
                            help="Project number (or --all).")
        parser.add_argument("--all", action="store_true", help="All projects with pair devices, one after the other.")
        parser.add_argument("--device", type=int, default=None, help="Only this device (id).")
        parser.add_argument("--from", dest="start", type=_day, default=None, metavar="YYYY-MM-DD",
                            help="Events from this day on (default: since the last scan, see --full).")
        parser.add_argument("--to", dest="end", type=_day, default=None, metavar="YYYY-MM-DD",
                            help="Events up to this day, inclusive (default: all data).")
        parser.add_argument("--include-archived", action="store_true", help="Also read archived measurements.")
        parser.add_argument("--full", action="store_true",
                            help="Scan the whole history, not only what came since the last scan.")
        parser.add_argument("--pause", type=float, default=0.0, metavar="SECONDS",
                            help="Pause between the devices and (with --all) the projects - less load.")
        parser.add_argument("--dry-run", action="store_true", help="Detect and count only, write nothing.")
        parser.add_argument("--user", default=None, metavar="USERNAME", help="Started by this user.")

    def handle(self, *args, **options):
        project_id, everything = options["project_id"], options["all"]
        if (project_id is None) == (not everything):
            raise CommandError("give exactly one of project_id or --all")
        if everything and options["device"] is not None:
            raise CommandError("--device only works with a project_id")
        if options["pause"] < 0:
            raise CommandError("--pause must not be negative")
        if options["full"] and options["start"] is not None:
            raise CommandError("--full and --from exclude each other")
        user = None
        if options["user"]:
            user = User.objects.using(DEFAULT_DB_ALIAS).filter(username=options["user"]).first()
            if user is None:
                raise CommandError(f"unknown user {options['user']}")
        end = options["end"] + timedelta(days=1) - timedelta(microseconds=1) if options["end"] else None

        def progress(device, events, span):
            label = device_model_of(device) or device.type or "-"
            self.stdout.write(f"device {device.pk} ({label}): {len(events)} events")
            self.stdout.write(f"  Zeitraum: {_span_text(span)}")

        def scan_project(project):
            try:
                return run_scan(project, device_id=options["device"], start=options["start"], end=end,
                                include_archived=options["include_archived"], dry_run=options["dry_run"],
                                user=user, progress=progress, full=options["full"], pause=options["pause"])
            except ScanError as exc:
                raise CommandError(str(exc)) from exc

        if not everything:
            self._print_result(scan_project(project_id))
            return

        began = time.monotonic()
        projects = pair_projects()
        totals, done, failed, skipped = dict.fromkeys(CLASSES, 0), 0, [], []
        for number, project in enumerate(projects):
            if options["pause"] and number:
                time.sleep(options["pause"])
            self.stdout.write(f"project {project}")
            try:  # run_scan releases the project database's connection itself
                result = run_scan(project, start=options["start"], end=end,
                                  include_archived=options["include_archived"], dry_run=options["dry_run"],
                                  user=user, progress=progress, full=options["full"], pause=options["pause"])
            except ScanError as exc:  # e.g. the project has no devices any more
                skipped.append(project)
                wlog(f"project {project}: skipped: {exc}", tag=TAG)
                self.stdout.write(f"project {project}: skipped ({exc})")
                continue
            except Exception as exc:  # noqa: BLE001 - one project's failure must not stop the others
                failed.append(project)
                elog(f"project {project}: scan failed: {exc!r}", tag=TAG)
                self.stdout.write(f"project {project}: FAILED ({exc!r})")
                continue
            done += 1
            for klass, count in result["events"].items():
                totals[klass] = totals.get(klass, 0) + count
            self.stdout.write(f"  project {project} Zeitraum: {_span_text(result['span'])}")
        for klass, count in totals.items():
            self.stdout.write(f"{klass}: {count}")
        self.stdout.write(f"{done} projects scanned, {len(skipped)} skipped, {len(failed)} failed, {round(time.monotonic() - began, 1)}s")
        if failed:
            wlog(f"{len(failed)} projects failed: {failed}", tag=TAG)
            raise CommandError(f"{len(failed)} projects failed: {failed}")

    def _print_result(self, result):
        for klass, count in result["events"].items():
            self.stdout.write(f"{klass}: {count}")
        self.stdout.write(f"Zeitraum: {_span_text(result['span'])}")
        outdoor = result.get("outdoor_climate") or {}
        if outdoor:
            self.stdout.write(f"Außenklima (Open-Meteo): {outdoor['rows']} Stunden "
                              f"{'gespeichert' if outdoor['stored'] else 'gelesen (dry run, nicht gespeichert)'}"
                              f", {outdoor['locations']} Orte"
                              f"{', fehlgeschlagen: ' + str(outdoor['failed']) if outdoor['failed'] else ''}")
        saved = "dry run, nothing saved" if result["scan_id"] is None else f"scan {result['scan_id']}"
        self.stdout.write(f"{result['devices']} devices, {result['skipped']} skipped, "
                          f"{result['seconds']}s ({saved})")
