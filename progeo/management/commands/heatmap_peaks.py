from django.core.management.base import CommandError

from progeo.management.commands._base import BaseCommand

MAX_DAYS = 730


class Command(BaseCommand):
    help = (
        "Compute the missing heatmap v2 maxima snapshots (ProgeoHeatmapPeaks) "
        "now - what the update_heatmap_peaks task does every 6 hours "
        "(helper/heatmap_peak_history.py). A plan without snapshots of the "
        "current configuration starts --days back (task: 2 days); --rebuild "
        "computes the snapshots of those days anew (tracks included).\n\n"
        "Examples:\n"
        "  python manage.py heatmap_peaks\n"
        "  python manage.py heatmap_peaks --location 3018 --days 50 --rebuild"
    )

    def add_arguments(self, parser):
        parser.add_argument("--location", type=int, default=None, help="Only this location (pk).")
        parser.add_argument("--days", type=int, default=None, help=f"How far back to start (at most {MAX_DAYS}).")
        parser.add_argument("--rebuild", action="store_true", help="Compute the snapshots of those days anew.")

    def handle(self, *args, **options):
        from progeo.helper.heatmap_peak_history import update_all

        days = options["days"]
        if days is not None and not 1 <= days <= MAX_DAYS:
            raise CommandError(f"--days must be between 1 and {MAX_DAYS}.")
        if options["rebuild"] and days is None:
            raise CommandError("--rebuild needs --days.")
        result = update_all(location_id=options["location"], days=days, rebuild=options["rebuild"])
        self.stdout.write(self.style.SUCCESS(
            f"Heatmap maxima: {result['locations']} location(s), {result['plans']} plan(s), "
            f"{result['added']} snapshot(s) added, {result['skipped']} skipped, measure events {result['events']}"
            + (f", failed: {result['failed']}" if result["failed"] else ".")
        ))
