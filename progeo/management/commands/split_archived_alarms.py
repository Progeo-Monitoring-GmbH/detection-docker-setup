import time

from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS, connections, transaction

from progeo.helper.basics import elog, ilog
from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Split the alarms that span archived and real measurements "
        "(helper/alarm_archive_split.py) - for data archived before archiving "
        "did so itself. Only devices with archived measurements are looked at, "
        "only their alarms overlapping the archived span. Idempotent; no "
        "notifications.\n\n"
        "Gentle on the server: one database after the other, each connection "
        "closed once its database is done (~1000 project databases: left open "
        "they are ~1000 Postgres processes), one short transaction per device, "
        "a pause between databases. Every database only with --all.\n\n"
        "Examples:\n"
        "  python manage.py split_archived_alarms --location 602 --dry-run\n"
        "  python manage.py split_archived_alarms --location 602\n"
        "  python manage.py split_archived_alarms --all --dry-run\n"
        "  python manage.py split_archived_alarms --all --pause 2"
    )

    def add_arguments(self, parser):
        parser.add_argument("--location", type=int, default=None, help="Only this location (and its database).")
        parser.add_argument("--db", default=None, help="Only this database.")
        parser.add_argument("--all", action="store_true",
                            help="Every database - required when neither --location nor --db is given.")
        parser.add_argument("--pause", type=float, default=1.0,
                            help="Seconds to wait between two databases (default 1).")
        parser.add_argument("--dry-run", action="store_true", help="Report, change nothing.")

    def handle(self, *args, **options):
        from progeo.helper.location_access import location_id_db
        from progeo.tasks import _task_databases

        location_id = options["location"]
        if location_id is not None:
            db_names = [options["db"] or location_id_db(None, location_id)]
        elif options["db"]:
            db_names = [options["db"]]
        elif options["all"]:
            db_names = _task_databases(None, measurements=True)
        else:
            raise CommandError(
                "Give --location or --db - or --all for every database "
                "(heavy: try --all --dry-run first, at a quiet time)."
            )
        if options["pause"] < 0:
            raise CommandError("--pause must not be negative.")

        total = 0
        for index, db_name in enumerate(db_names, start=1):
            if index > 1 and options["pause"]:
                time.sleep(options["pause"])
            try:
                created = self._split_db(db_name, location_id, options["dry_run"])
            except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
                elog(f"[split_archived_alarms] db={db_name} failed: {exc}")
                continue
            finally:
                _release(db_name)
            if created:
                ilog(f"[split_archived_alarms] db={db_name} alarms split off={created}")
            if len(db_names) > 1:
                self.stdout.write(f"[{index}/{len(db_names)}] {db_name}: {created} alarm(s) split off")
            total += created
        self.stdout.write(self.style.SUCCESS(
            f"{total} alarm(s) split off." + (" (dry run, nothing changed)" if options["dry_run"] else "")
        ))

    def _split_db(self, db_name, location_id, dry_run) -> int:
        from django.db.models import Max, Min

        from progeo.helper.alarm_archive_split import split_alarms_at_archive
        from progeo.v1.models import ProgeoMeasurement

        archived = ProgeoMeasurement.objects.using(db_name).filter(archived=True)
        if location_id is not None:
            archived = archived.filter(device__location_id=location_id)
        # One pass over the measurements: the archived span of each device -
        # only alarms overlapping it can span archived and real data.
        spans = list(
            archived.order_by().values("device_id").annotate(since=Min("last_fetched"), until=Max("last_fetched"))
        )
        created = 0
        for span in spans:
            # One short transaction per device instead of one for the whole
            # database: locks and the dry run's rollback stay small.
            with transaction.atomic(using=db_name):
                created += split_alarms_at_archive(db_name, {span["device_id"]}, since=span["since"], until=span["until"])
                if dry_run:
                    transaction.set_rollback(True, using=db_name)
        return created


def _release(db_name):
    """Close the connection of a project database once it is done - outside a
    request nobody does. Never "default" nor one inside a transaction."""
    connection = connections[db_name]
    if db_name != DEFAULT_DB_ALIAS and not connection.in_atomic_block:
        connection.close()
