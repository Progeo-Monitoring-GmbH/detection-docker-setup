"""Import stored GeobaseWEB uploads (again) - e.g. once a station got its
project_id in progeo/v1/legacy/geobase/sites.py:

    manage.py geobase_import                       every importable file of every site
    manage.py geobase_import --site Afvalzorg      one site
    manage.py geobase_import --site Afvalzorg files/database_20261116_144900.zip
    manage.py geobase_import --reset               delete the stored geologger runs first

Already stored runs are skipped, so it can be repeated. --reset deletes the
geologger runs of the sites first (measurements of the databases / C2 day
files, Ankopplung runs - imports.reset_runs) and imports them anew, e.g.
after the import changed how it stores them. One line per file,
written at once (also through `docker exec` without -t); a file that fails
is logged (GeobaseEvent ERROR) and the run goes on. Only one run at a time:
two would both find a run "not stored yet" and store it twice.
"""

import time
from contextlib import contextmanager

from django.core.management.base import BaseCommand, CommandError
from django.db import DEFAULT_DB_ALIAS, connections

from progeo.v1.legacy.geobase import storage
from progeo.v1.legacy.geobase.imports import import_upload, is_importable, reset_runs
from progeo.v1.legacy.geobase.sites import SITES

# pg advisory lock key of the command ("GEOB").
LOCK_KEY = 0x47454F42


@contextmanager
def _single_run():
    # Raw SQL: the ORM has no advisory locks. Unlike a lock row or a cache
    # key, Postgres drops it when the process dies (Ctrl+C, kill) - no stale
    # lock to clean up. Constant key, bound parameter.
    connection = connections[DEFAULT_DB_ALIAS]
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_try_advisory_lock(%s)", [LOCK_KEY])
        if not cursor.fetchone()[0]:
            raise CommandError("another geobase_import is running - wait for it to finish")
    try:
        yield
    finally:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock(%s)", [LOCK_KEY])


class Command(BaseCommand):
    help = "Import stored GeobaseWEB uploads into devices and measurements."

    def add_arguments(self, parser):
        parser.add_argument("--site", choices=sorted(SITES))
        parser.add_argument("--reset", action="store_true",
                            help="delete the stored geologger runs of the sites before importing them again")
        parser.add_argument("files", nargs="*", help="paths relative to the site folder, e.g. files/database_...zip")

    def _say(self, line, style=None):
        self.stdout.write(style(line) if style else line)
        self.stdout.flush()

    def handle(self, *args, **options):
        sites = [options["site"]] if options["site"] else sorted(SITES)
        if options["files"] and not options["site"]:
            raise CommandError("files need --site")
        if options["files"] and options["reset"]:
            raise CommandError("--reset imports a whole site again, not single files")
        with _single_run():
            if options["reset"]:
                for site in sites:
                    counts = reset_runs(site)
                    self._say(f"{site}: deleted {counts['measurements']} measurements, "
                              f"{counts['coupling']} Ankopplung runs")
            totals = self._import(sites, options["files"])
        self._say(f"done: {totals['files']} files, {totals['created']} new, {totals['updated']} completed, "
                  f"{totals['coupling']} Ankopplung, {totals['skipped']} known, {totals['failed']} failed")

    def _import(self, sites, files) -> dict:
        from progeo.v1.models import GeobaseEvent

        totals = {"files": 0, "created": 0, "updated": 0, "coupling": 0, "skipped": 0, "failed": 0}
        for site in sites:
            root = storage.site_dir(site)
            if files:
                relpaths = files
            else:
                relpaths = sorted(
                    path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file()
                ) if root.is_dir() else []
            importable = [relpath for relpath in relpaths if is_importable(site, relpath)]
            for relpath in sorted(set(relpaths) - set(importable)) if files else ():
                self._say(f"{site}/{relpath}: not importable", self.style.WARNING)
            if importable:
                self._say(f"{site}: {len(importable)} files")
            for number, relpath in enumerate(importable, 1):
                started = time.monotonic()
                totals["files"] += 1
                try:
                    result = import_upload(site, relpath)
                except Exception as error:  # noqa: BLE001 - one broken file must not end the run
                    totals["failed"] += 1
                    GeobaseEvent.objects.using(DEFAULT_DB_ALIAS).create(
                        site=site, kind=GeobaseEvent.Kind.ERROR, name=relpath.rsplit("/", 1)[-1][:255],
                        detail={"reason": f"import failed: {error!r}"[:2000], "file": relpath},
                    )
                    self._say(f"[{number}/{len(importable)}] {site}/{relpath}: FAILED {error!r}", self.style.ERROR)
                    continue
                for key in ("created", "updated", "coupling", "skipped"):
                    totals[key] += getattr(result, key)
                line = (f"[{number}/{len(importable)}] {site}/{relpath}: {result.created} new, "
                        f"{result.updated} completed, {result.coupling} Ankopplung, "
                        f"{result.skipped} known ({time.monotonic() - started:.1f}s)")
                if result.reason:
                    line += f" - {result.reason}"
                self._say(line)
        return totals
