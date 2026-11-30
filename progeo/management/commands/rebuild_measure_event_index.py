from progeo.helper.basics import ilog
from progeo.helper.measure_events.store import rebuild_index
from progeo.management.commands._base import BaseCommand

TAG = "[MEASURE-EVENTS]"


class Command(BaseCommand):
    help = (
        "ProgeoMeasureEventIndex: one row per measure event in \"default\" for the\n"
        "cross-project list (helper/measure_events/store.py). Saving events and\n"
        "reviews keeps it current; this rebuilds it from the events of the\n"
        "project databases (and of those still in \"default\") and removes\n"
        "rows whose event is gone.\n\n"
        "Examples:\n"
        "  python manage.py rebuild_measure_event_index\n"
        "  python manage.py rebuild_measure_event_index --project 5968 5838"
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--project", dest="projects", type=int, nargs="+", action="extend", metavar="N",
            help="Only these projects (default: all).",
        )

    def handle(self, *args, **options):
        counts = rebuild_index(options["projects"])
        for project_id, rows in sorted(counts.items()):
            self.stdout.write(f"project {project_id}: {rows}")
        ilog(f"index rebuilt: {len(counts)} projects, {sum(counts.values())} rows", tag=TAG)
