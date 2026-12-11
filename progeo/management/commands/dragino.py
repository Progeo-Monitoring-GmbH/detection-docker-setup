import json
from pathlib import Path

from django.core.management.base import CommandError

from progeo.helper import dragino_registry as registry
from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Dragino NB-IoT sensors (smartex io point sensors, dm-Dragino): their master data and the import of "
        "their packets (helper/dragino_registry.py, helper/dragino_ingest.py). Every write is a dry run "
        "without --apply.\n\n"
        "  sensors                      list the registered sensors\n"
        "  unassigned                   Dragino devices whose IMEI is not registered (placeholders)\n"
        "  register --imei .. --location <id> [--label .. --type io_point|dm_dragino --divider 10000\n"
        "           --divider-real 9950 --supply-v 12 --firmware v1.2.5 --iccid .. --point <n>]\n"
        "                               add/update a sensor, then move what it sent before (reprocess)\n"
        "  replace <old imei> <new imei> --since 2026-03-06 [--iccid .. --firmware ..]\n"
        "                               a new sensor at the same measuring point (history stays)\n"
        "  import-list <file.xlsx|file.csv> --location <id> [--type ..]\n"
        "                               register the sensors of a production list ('Nummerierung Smartex\n"
        "                               IO Punktsensoren-<project>.xlsx'; PW is never read): preview, then\n"
        "                               new and changed rows with --apply (conflicts are left out)\n"
        "  remove <imei>                drop a sensor from the registry (its measurements stay)\n"
        "  reprocess <imei>... | --all  convert what sensors stored before they were registered\n"
        "  sync [--source dragino_old.txt dragino.txt]\n"
        "                               import the log: appended part since the last run, or whole files\n"
        "  compare <old table .json | URL> [--json]\n"
        "                               parallel run: the old script's table (bad_dragino.php) next to the\n"
        "                               portal - assignment, packet, values (helper/dragino_compare.py)\n"
        "  log-report [--source dragino_old.txt dragino.txt] [--gap-hours 24] [--json]\n"
        "                               per IMEI: gaps in the log, receiver outages, values missing in the\n"
        "                               portal (default: both log files from the server)\n\n"
        "Examples:\n"
        "  python manage.py dragino import-list herne.xlsx --location 3037 --apply\n"
        "  python manage.py dragino replace 863663069826130 860631079035599 --since 2026-03-06 --apply\n"
        "  python manage.py dragino sync --source dragino_old.txt dragino.txt --apply\n"
        "  python manage.py dragino compare bad_dragino.php.json\n"
        "  python manage.py dragino log-report --gap-hours 48"
    )

    def add_arguments(self, parser):
        parser.add_argument("action", choices=["sensors", "unassigned", "register", "replace", "import-list",
                                               "remove", "reprocess", "sync", "compare", "log-report"])
        parser.add_argument("args", nargs="*")
        parser.add_argument("--apply", action="store_true", help="Write (default: dry run).")
        parser.add_argument("--imei")
        parser.add_argument("--location", type=int)
        parser.add_argument("--label")
        parser.add_argument("--type", dest="sensor_type", choices=registry.SENSOR_TYPES)
        parser.add_argument("--divider", type=float)
        parser.add_argument("--divider-real", type=float)
        parser.add_argument("--supply-v", type=float)
        parser.add_argument("--firmware")
        parser.add_argument("--iccid")
        parser.add_argument("--point", type=int, help="sensor_order of the measure point")
        parser.add_argument("--since", help="replace: date of the swap (UTC)")
        parser.add_argument("--all", action="store_true", help="reprocess: every registered sensor")
        parser.add_argument("--source", nargs="+",
                            help="sync / log-report: local copies of the log files, oldest first")
        parser.add_argument("--gap-hours", type=float, default=24, help="log-report: gaps longer than this")
        parser.add_argument("--json", action="store_true", help="compare / log-report: the whole report as JSON")

    def _print(self, value):
        self.stdout.write(json.dumps(value, indent=2, ensure_ascii=False, default=str))

    def handle(self, *args, **options):
        from progeo.helper import dragino_ingest as ingest

        action, rest, apply = options["action"], options["args"], options["apply"]
        try:
            if action == "sensors":
                self._print(sorted(registry.load().values(), key=lambda e: (e["location_id"], e.get("label") or "")))
            elif action == "unassigned":
                self._print(ingest.unassigned_sensors())
            elif action == "register":
                entry = {
                    "imei": options["imei"], "location_id": options["location"], "label": options["label"],
                    "sensor_type": options["sensor_type"], "divider_ohm": options["divider"],
                    "divider_real_ohm": options["divider_real"], "supply_v": options["supply_v"],
                    "firmware": options["firmware"], "iccid": options["iccid"], "measure_point": options["point"],
                }
                self._register([entry], apply)
            elif action == "import-list":
                from progeo.helper import dragino_onboarding as onboarding

                if len(rest) != 1 or options["location"] is None:
                    raise CommandError("import-list <file.xlsx|file.csv> --location <id>")
                path = Path(rest[0])
                result = onboarding.preview(path.read_bytes(), path.name, options["location"],
                                            options["sensor_type"] or registry.IO_POINT)
                self._print(onboarding.public(result))
                if apply:
                    self._print(onboarding.apply(result))
            elif action == "replace":
                if len(rest) != 2 or not options["since"]:
                    raise CommandError("replace <old imei> <new imei> --since <date>")
                if not apply:
                    self._print({"would replace": rest, "since": options["since"]})
                    return
                old, new = registry.replace(rest[0], rest[1], options["since"], iccid=options["iccid"],
                                            firmware=options["firmware"])
                self._print({"old": old, "new": new, "reprocess": ingest.reprocess([old["imei"], new["imei"]],
                                                                                   apply=True)})
            elif action == "remove":
                if not rest:
                    raise CommandError("remove <imei>")
                self._print({imei: registry.remove(imei) if apply else imei in registry.load() for imei in rest})
            elif action == "reprocess":
                imeis = list(registry.load()) if options["all"] else rest
                self._print(ingest.reprocess(imeis, apply=apply))
            elif action == "sync":
                sources = [(Path(path).name, Path(path).read_bytes()) for path in options["source"] or []]
                self._print(ingest.sync(apply=apply, sources=sources or None))
            elif action in ("compare", "log-report"):
                self._check(action, rest, options)
        except registry.RegistryError as exc:
            raise CommandError(str(exc)) from exc
        if not apply and action not in ("sensors", "unassigned", "compare", "log-report"):
            self.stdout.write("dry run - nothing written, use --apply")

    def _check(self, action, rest, options):
        """The read-only checks of the parallel run (helper/dragino_compare.py)."""
        from progeo.helper import dragino_compare as compare
        from progeo.helper import dragino_log as log

        if action == "compare":
            if len(rest) != 1:
                raise CommandError("compare <old table .json | URL>")
            report = compare.compare_old_table(compare.load_old_table(compare.read_source(rest[0])),
                                               last_import=log.load_state().get("last_run"))
            lines = compare.format_compare(report)
        else:
            sources = options["source"] or [log.LOG_BASE_URL + log.ARCHIVE, log.LOG_BASE_URL + log.CURRENT]
            packets = []
            for source in sources:
                packets += log.parse_log(compare.read_source(source))[0]
            report = compare.log_report(packets, gap_hours=options["gap_hours"])
            lines = compare.format_log_report(report)
        if options["json"]:
            self._print(report)
        else:
            self.stdout.write("\n".join(lines))

    def _register(self, entries, apply):
        from progeo.helper import dragino_ingest as ingest

        if not apply:
            self._print([{**registry.normalize({**registry.load().get(e["imei"] or "", {}),
                                               **{k: v for k, v in e.items() if v is not None}})}
                         for e in entries])
            return
        stored = [registry.register(entry) for entry in entries]
        devices = [ingest.sync_device(entry, apply=True)[2] for entry in stored]
        self._print({"registered": stored, "devices": devices,
                     "reprocess": ingest.reprocess([entry["imei"] for entry in stored], apply=True)})
