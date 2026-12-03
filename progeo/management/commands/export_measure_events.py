from pathlib import Path

from django.core.management.base import CommandError

from progeo.helper.basics import ilog
from progeo.helper.measure_events.export import export_dataset
from progeo.helper.measure_events.scenes import export_scenes
from progeo.management.commands._base import BaseCommand

TAG = "[MEASURE-EVENTS]"


class Command(BaseCommand):
    help = (
        "Export the training data of the measure events (helper/measure_events/export.py):\n"
        "windows.npz (3 days before to 7 days after the onset, 30-min grid) and labels.csv\n"
        "(ratings per reviewer, mean ratings as soft targets, features, scores). Only reviewed\n"
        "events unless --include-unreviewed. Existing files are only replaced with --force.\n\n"
        "For the consumer: cells without data are NaN in x - the mask is authoritative. The label\n"
        "features (retain_*, fall_sharpness, max_step_frac, roughness, ...) are unbounded ratios to\n"
        "the rise height: clip or robust-scale them before training.\n"
        "windows.npz also holds `climate` (events, 4, cells): outdoor temperature (°C), outdoor relative\n"
        "humidity (%), outdoor dew point (°C) at the location (Open-Meteo, as stored by the scans) and the\n"
        "dew point (°C) of the device's own sensor, in the same cells, raw, NaN where missing or implausible.\n\n"
        "Examples:\n"
        "  python manage.py export_measure_events --out /tmp/me-export\n"
        "  python manage.py export_measure_events --project 5968 5838 --out ./export --include-unreviewed\n\n"
        "--scenes writes the scenes of the leak model instead (helper/measure_events/scenes.py,\n"
        "docs/specs/measure_events_nn.md): per event all sensors of the device with their places on the plan,\n"
        "the product, the corrupt-data flags, the climate and the ratings per sensor - scenes/*.npz and\n"
        "scenes.jsonl. Both formats mark the evaluation set (never train on it).\n"
        "  python manage.py export_measure_events --scenes --out ./scenes\n"
        "  python manage.py export_measure_events --scenes --include-unreviewed --limit 2000 --out ./pretrain"
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--project", dest="projects", type=int, nargs="+", action="extend", metavar="N",
            help="Only these projects (default: all with events in the index).",
        )
        parser.add_argument("--out", required=True, metavar="DIR", help="Target directory (created).")
        parser.add_argument("--include-unreviewed", action="store_true", help="Also events without a rating.")
        parser.add_argument("--force", action="store_true", help="Overwrite earlier files.")
        parser.add_argument("--scenes", action="store_true",
                            help="Write the scenes of the leak model (scenes/*.npz, scenes.jsonl).")
        parser.add_argument("--limit", type=int, default=None, metavar="N",
                            help="With --scenes: at most N scenes (e.g. a sample for the pretraining).")

    def handle(self, *args, **options):
        if options["limit"] is not None and (options["limit"] < 1 or not options["scenes"]):
            raise CommandError("--limit takes a positive number and needs --scenes")
        if options["scenes"]:
            try:
                stats = export_scenes(options["projects"], Path(options["out"]), options["include_unreviewed"],
                                      options["force"], options["limit"])
            except FileExistsError as exc:
                raise CommandError(str(exc)) from exc
            self.stdout.write(f"{stats['scenes']} scenes ({stats['rated_sensors']} rated sensors, "
                              f"{stats['evaluation']} in the evaluation set, {stats['skipped']} without data) "
                              f"-> {options['out']}")
            ilog(f"export scenes: {stats}", tag=TAG)
            return
        try:
            stats = export_dataset(
                options["projects"], Path(options["out"]), options["include_unreviewed"], options["force"]
            )
        except FileExistsError as exc:
            raise CommandError(str(exc)) from exc
        self.stdout.write(f"{stats['events']} events, {stats['windows']} windows -> {options['out']}")
        ilog(f"export: {stats}", tag=TAG)
