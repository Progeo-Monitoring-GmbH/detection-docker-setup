from argparse import ArgumentTypeError
from datetime import datetime, timedelta

from django.contrib.auth.models import User
from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS

from progeo.helper.device_overview import device_model_of
from progeo.helper.measure_events.scan import ScanError, run_scan
from progeo.management.commands._base import BaseCommand


def _day(value):
    try:
        return datetime.strptime(value, "%Y-%m-%d")
    except ValueError as exc:
        raise ArgumentTypeError(f"not a date (YYYY-MM-DD): {value}") from exc


class Command(BaseCommand):
    help = (
        "Search the measurement series (EP/WP without disturbance profile) of a project's devices for\n"
        "measure events - leak, step, box, spike, overlay - and save them for the staff review\n"
        "(helper/measure_events/scan.py). A re-run updates the events found before; reviewed events\n"
        "are never deleted or moved. smartex io and IMEI devices are skipped.\n\n"
        "Examples:\n"
        "  python manage.py detect_measure_events 5968 --dry-run\n"
        "  python manage.py detect_measure_events 5968 --device 812 --from 2026-08-01 --to 2026-11-30\n"
        "  python manage.py detect_measure_events 5838 --include-archived --user USERNAME"
    )

    def add_arguments(self, parser):
        parser.add_argument("project_id", type=int, help="Project number.")
        parser.add_argument("--device", type=int, default=None, help="Only this device (id).")
        parser.add_argument("--from", dest="start", type=_day, default=None, metavar="YYYY-MM-DD",
                            help="Events from this day on (default: all data).")
        parser.add_argument("--to", dest="end", type=_day, default=None, metavar="YYYY-MM-DD",
                            help="Events up to this day, inclusive (default: all data).")
        parser.add_argument("--include-archived", action="store_true", help="Also read archived measurements.")
        parser.add_argument("--dry-run", action="store_true", help="Detect and count only, write nothing.")
        parser.add_argument("--user", default=None, metavar="USERNAME", help="Started by this user.")

    def handle(self, *args, **options):
        user = None
        if options["user"]:
            user = User.objects.using(DEFAULT_DB_ALIAS).filter(username=options["user"]).first()
            if user is None:
                raise CommandError(f"unknown user {options['user']}")
        end = options["end"] + timedelta(days=1) - timedelta(microseconds=1) if options["end"] else None

        def progress(device, events):
            label = device_model_of(device) or device.type or "-"
            self.stdout.write(f"device {device.pk} ({label}): {len(events)} events")

        try:
            result = run_scan(options["project_id"], device_id=options["device"], start=options["start"], end=end,
                              include_archived=options["include_archived"], dry_run=options["dry_run"],
                              user=user, progress=progress)
        except ScanError as exc:
            raise CommandError(str(exc)) from exc

        for klass, count in result["events"].items():
            self.stdout.write(f"{klass}: {count}")
        saved = "dry run, nothing saved" if result["scan_id"] is None else f"scan {result['scan_id']}"
        self.stdout.write(f"{result['devices']} devices, {result['skipped']} skipped, "
                          f"{result['seconds']}s ({saved})")
