"""manage.py find_shared_device_hashes: devices whose samples come from more
than one physical controller.

The sample endpoint (DeviceViewSet.catch_live_data) files a sample under the
device_hash it carries - without one under the project_id. Two controllers
flashed with the same config (same device_hash, or none) therefore write into
one device: they overwrite each other's ip/chip_id, and the status pages show
only one of them as online. Each controller sends its own chip_id and mac
(raw_data of the measurement), so a device with several of them within the
window is shared.
"""
import json
from datetime import datetime, timedelta

from django.db import connections
from django.db.models import Count, Max
from django.utils import timezone

from progeo.management.commands._base import BaseCommand


def _text(value):
    """A raw_data value as text, None if empty."""
    if value in (None, ""):
        return None
    return str(value).strip() or None


def group_controllers(rows):
    """[{"chip_id", "mac", "samples", "last_seen"}] of the physical
    controllers behind `rows` ((chip_id, mac, samples, last_seen) per distinct
    pair). A controller is its chip_id; a row without one (older firmware)
    joins the controller with its mac, else stands for its own."""
    controllers = {}
    by_mac = {}
    with_chip = [row for row in rows if _text(row[0])]
    without_chip = [row for row in rows if not _text(row[0])]
    for chip_id, mac, samples, last_seen in [*with_chip, *without_chip]:
        chip_id, mac = _text(chip_id), _text(mac)
        if chip_id is None and mac is None:
            continue
        key = ("chip", chip_id) if chip_id else by_mac.get(mac.lower(), ("mac", mac.lower()))
        entry = controllers.setdefault(key, {"chip_id": chip_id, "macs": set(), "samples": 0, "last_seen": None})
        if mac:
            entry["macs"].add(mac.lower())
            by_mac.setdefault(mac.lower(), key)
        entry["samples"] += samples
        if last_seen and (entry["last_seen"] is None or last_seen > entry["last_seen"]):
            entry["last_seen"] = last_seen
    return [
        {"chip_id": entry["chip_id"], "mac": ", ".join(sorted(entry["macs"])) or None,
         "samples": entry["samples"], "last_seen": entry["last_seen"]}
        # Newest first, those without a time last.
        for entry in sorted(controllers.values(), key=lambda item: (item["last_seen"] is not None,
                                                                    item["last_seen"] or datetime.min), reverse=True)
    ]


def shared_devices(db_name, since):
    """The devices of `db_name` with samples from more than one controller
    since `since`: [{"db", "device_id", "raw_hash", "project_id", "location",
    "hash_is_project_id", "controllers"}]."""
    from progeo.v1.models import ProgeoDevice, ProgeoMeasurement

    rows = (
        ProgeoMeasurement.objects.using(db_name)
        .filter(last_fetched__gte=since, raw_data__has_any_keys=["chip_id", "mac"])
        .values_list("device_id", "raw_data__chip_id", "raw_data__mac")
        .annotate(samples=Count("id"), last_seen=Max("last_fetched"))
        .order_by()
    )
    per_device = {}
    for device_id, chip_id, mac, samples, last_seen in rows:
        per_device.setdefault(device_id, []).append((chip_id, mac, samples, last_seen))

    shared = {}
    for device_id, device_rows in per_device.items():
        controllers = group_controllers(device_rows)
        if len(controllers) > 1:
            shared[device_id] = controllers
    if not shared:
        return []

    devices = ProgeoDevice.objects.using(db_name).select_related("location").in_bulk(list(shared))
    result = []
    for device_id, controllers in shared.items():
        device = devices.get(device_id)
        raw_hash = getattr(device, "raw_hash", None)
        project_id = getattr(device, "project_id", None)
        location = getattr(device, "location", None)
        result.append({
            "db": db_name,
            "device_id": device_id,
            "raw_hash": raw_hash,
            "project_id": project_id,
            "location": location.name if location else None,
            # Samples without a device_hash land under the project_id.
            "hash_is_project_id": raw_hash is not None and project_id is not None and raw_hash == str(project_id),
            "controllers": controllers,
        })
    return sorted(result, key=lambda item: str(item["raw_hash"]))


class Command(BaseCommand):
    help = (
        "List devices whose samples come from more than one physical controller (different "
        "chip_id/mac in raw_data) - controllers flashed with the same device_hash, or without "
        "one (then filed under the project_id). They overwrite each other's ip and only one "
        "of them shows as online. Read-only.\n\n"
        "Examples:\n"
        "  python manage.py find_shared_device_hashes\n"
        "  python manage.py find_shared_device_hashes --days 30\n"
        "  python manage.py find_shared_device_hashes --db p7011 --json"
    )

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=7, help="Look at the samples of the last N days (default 7).")
        parser.add_argument("--db", action="append", dest="dbs", default=None,
                            help="Only this database (repeatable). Default: every database with measurements.")
        parser.add_argument("--json", action="store_true", help="Print the result as JSON.")

    def handle(self, *args, **options):
        from progeo.helper.basics import elog
        from progeo.helper.device_status_job import detailed_status_databases

        if options["days"] < 1:
            self.stderr.write(self.style.ERROR("--days must be at least 1"))
            return
        since = timezone.now() - timedelta(days=options["days"])
        db_names = options["dbs"] or detailed_status_databases()

        found, failed = [], []
        for db_name in db_names:
            try:
                found.extend(shared_devices(db_name, since))
            except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
                elog(f"[find_shared_device_hashes] db={db_name} failed: {exc}")
                failed.append(db_name)
            finally:
                # Hundreds of project databases: never keep them all open -
                # but never close one inside an open transaction (a caller's
                # atomic block, the tests' rollback) either: it would be lost.
                if db_name in connections and not connections[db_name].in_atomic_block:
                    connections[db_name].close()

        if options["json"]:
            self.stdout.write(json.dumps({"devices": found, "failed": failed}, indent=2, default=str))
            return

        for item in found:
            hint = "  (hash = project_id: config without device_hash)" if item["hash_is_project_id"] else ""
            self.stdout.write(self.style.WARNING(
                f"{item['db']}  device {item['device_id']}  {item['raw_hash']}  "
                f"project {item['project_id']}  {item['location'] or '-'}  "
                f"{len(item['controllers'])} controllers{hint}"
            ))
            for controller in item["controllers"]:
                self.stdout.write(
                    f"    chip_id={controller['chip_id'] or '-':<10} mac={controller['mac'] or '-':<17}  "
                    f"samples={controller['samples']:<6} last={controller['last_seen']}"
                )
        for db_name in failed:
            self.stdout.write(self.style.ERROR(f"failed: {db_name}"))
        summary = (f"{len(found)} shared devices in {len(db_names)} databases "
                   f"(samples of the last {options['days']} days).")
        self.stdout.write(self.style.SUCCESS(summary) if not found else self.style.WARNING(summary))
