"""Remove the fake climate values legacy controllers without a climate sensor
stored (empty 12-bit field -> ~150 degC / ~1390 % rH, see
progeo/v1/legacy/executor.py PLAUSIBLE_*): temperature outside -40..85 degC and
humidity outside 0..100 % are set to NULL. Nothing else is touched.

Dry run by default - --apply writes.
"""
from django.core.management import CommandError
from django.db import DEFAULT_DB_ALIAS
from django.db.models import Q

from progeo.helper.project_dbs import (
    existing_project_aliases,
    project_alias,
    register_project_db,
    release_connection,
    split_enabled,
)
from progeo.management.commands._base import BaseCommand
from progeo.v1.legacy.executor import PLAUSIBLE_HUMIDITY, PLAUSIBLE_TEMPERATURE

BATCH_SIZE = 5000


def implausible(field, bounds):
    return Q(**{f"{field}__lt": bounds[0]}) | Q(**{f"{field}__gt": bounds[1]})


def clean_database(database, field, bounds, project_ids=None, apply=False):
    """Rows of `database` with an implausible `field`; NULLed when `apply`."""
    from progeo.v1.models import ProgeoMeasurement

    rows = ProgeoMeasurement.objects.using(database).filter(implausible(field, bounds))
    if project_ids:
        rows = rows.filter(Q(project_id__in=project_ids) | Q(device__location__project_id__in=project_ids))
    if not apply:
        return rows.count()
    total = 0
    while True:
        pks = list(rows.values_list("pk", flat=True)[:BATCH_SIZE])
        if not pks:
            return total
        total += ProgeoMeasurement.objects.using(database).filter(pk__in=pks).update(**{field: None})


class Command(BaseCommand):
    help = (
        "Set fake legacy climate values (temperature outside -40..85 degC, humidity outside 0..100 %)\n"
        "of existing measurements to NULL. Dry run by default - pass --apply to write.\n\n"
        "Examples:\n"
        "  python manage.py clean_legacy_climate --all\n"
        "  python manage.py clean_legacy_climate --project 4711 4712 --apply"
    )

    def add_arguments(self, parser):
        parser.add_argument("--project", nargs="+", type=int, default=[], help="Only these project ids.")
        parser.add_argument("--all", action="store_true", help="Every project.")
        parser.add_argument("--apply", action="store_true", help="Write the changes (default: dry run).")

    def handle(self, *args, **options):
        projects = options["project"]
        if not projects and not options["all"]:
            raise CommandError("Pass --project N [N ...] or --all.")
        apply = options["apply"]
        for database, project_ids in self.targets(projects):
            if database != DEFAULT_DB_ALIAS:
                register_project_db(database)
            try:
                temperature = clean_database(database, "temperature", PLAUSIBLE_TEMPERATURE, project_ids, apply)
                humidity = clean_database(database, "humidity", PLAUSIBLE_HUMIDITY, project_ids, apply)
            finally:
                if database != DEFAULT_DB_ALIAS:
                    release_connection(database)
            verb = "changed" if apply else "would change"
            self.stdout.write(
                f"{database}: {verb} (rows per field, a row can count for both) "
                f"temperature: {temperature}, humidity: {humidity}"
            )
        if not apply:
            self.stdout.write(self.style.SUCCESS("Dry run - nothing written. Pass --apply to write."))

    def targets(self, projects):
        """(database alias, project ids filter) pairs to clean."""
        if not split_enabled():
            return [(DEFAULT_DB_ALIAS, projects)]
        aliases = existing_project_aliases(refresh=True)
        if projects:
            try:
                wanted = {project_alias(project) for project in projects}
            except ValueError as exc:
                raise CommandError(f"Invalid --project: {exc}") from exc
            for project in projects:
                if project_alias(project) not in aliases:
                    self.stdout.write(f"keine Datenbank für Projekt {project}")
            aliases = [alias for alias in aliases if alias in wanted]
        # "default" still holds measurements of devices not yet moved.
        return [(DEFAULT_DB_ALIAS, projects), *[(alias, None) for alias in aliases]]
