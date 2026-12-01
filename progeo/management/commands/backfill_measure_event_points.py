from progeo.helper.basics import ilog
from progeo.helper.measure_events.store import backfill_qa_points
from progeo.management.commands._base import BaseCommand

TAG = "[MEASURE-EVENTS]"


class Command(BaseCommand):
    help = (
        "Readiness scoreboard (helper/readiness_qa.py): the flat points for rating\n"
        "measure events (once per rated sensor and reviewer) and marking regions (manual\n"
        "events). Saving a review or a region records them; this adds the ones of\n"
        "the reviews and regions saved before (or missed) - read from the project\n"
        "databases (and the events still in \"default\"), written in \"default\" as\n"
        "already notified, for staff members and superusers only.\n\n"
        "Run it once after the deploy. Running it again adds nothing - also after\n"
        "merges and moves: their copies of events and reviews get new ids but keep\n"
        "their times, and work its user has a point of at exactly that time already\n"
        "gains none.\n\n"
        "Examples:\n"
        "  python manage.py backfill_measure_event_points\n"
        "  python manage.py backfill_measure_event_points --project 5968 5838"
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--project", dest="projects", type=int, nargs="+", action="extend", metavar="N",
            help="Only these projects (default: all).",
        )

    def handle(self, *args, **options):
        counts = backfill_qa_points(options["projects"])
        self.stdout.write(f"events rated: {counts['rated']} new, regions marked: {counts['marked']} new")
        ilog(f"scoreboard points backfilled: {counts['rated']} ratings, {counts['marked']} regions", tag=TAG)
