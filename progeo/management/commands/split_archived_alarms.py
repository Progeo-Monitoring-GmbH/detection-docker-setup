from django.db import transaction

from progeo.helper.basics import elog, ilog
from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Split the alarms that span archived and real measurements "
        "(helper/alarm_archive_split.py) - for data archived before archiving "
        "did so itself. Only devices with archived measurements are looked at. "
        "Idempotent; no notifications.\n\n"
        "Examples:\n"
        "  python manage.py split_archived_alarms --location 602 --dry-run\n"
        "  python manage.py split_archived_alarms --location 602\n"
        "  python manage.py split_archived_alarms            # every database"
    )

    def add_arguments(self, parser):
        parser.add_argument("--location", type=int, default=None, help="Only this location (and its database).")
        parser.add_argument("--db", default=None, help="Only this database (default: every one).")
        parser.add_argument("--dry-run", action="store_true", help="Report, change nothing.")

    def handle(self, *args, **options):
        from progeo.helper.location_access import location_id_db
        from progeo.tasks import _task_databases

        location_id = options["location"]
        if location_id is not None:
            db_names = [options["db"] or location_id_db(None, location_id)]
        else:
            db_names = _task_databases(options["db"], measurements=True)

        total = 0
        for db_name in db_names:
            try:
                created = self._split_db(db_name, location_id, options["dry_run"])
            except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
                elog(f"[split_archived_alarms] db={db_name} failed: {exc}")
                continue
            if created:
                ilog(f"[split_archived_alarms] db={db_name} alarms split off={created}")
            total += created
        self.stdout.write(self.style.SUCCESS(
            f"{total} alarm(s) split off." + (" (dry run, nothing changed)" if options["dry_run"] else "")
        ))

    def _split_db(self, db_name, location_id, dry_run) -> int:
        from progeo.helper.alarm_archive_split import split_alarms_at_archive
        from progeo.v1.models import ProgeoMeasurement

        archived = ProgeoMeasurement.objects.using(db_name).filter(archived=True)
        if location_id is not None:
            archived = archived.filter(device__location_id=location_id)
        devices = set(archived.order_by().values_list("device_id", flat=True).distinct())
        if not devices:
            return 0
        with transaction.atomic(using=db_name):
            created = split_alarms_at_archive(db_name, devices)
            if dry_run:
                transaction.set_rollback(True, using=db_name)
        return created
