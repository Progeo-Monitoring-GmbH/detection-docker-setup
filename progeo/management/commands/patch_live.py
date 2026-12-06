import json
import os
import re
from urllib.error import HTTPError, URLError
from urllib.request import urlopen

from django.conf import settings

from progeo.helper.basics import dlog, elog, ilog
from progeo.management.commands._base import BaseCommand
from progeo.v1.creator import save_lageplan_upload
from progeo.v1.legacy.executor import fetch_legacy_data
from progeo.v1.models import (
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
)


def fetch_device_locations():
    devices = ProgeoDevice.objects.filter(location__isnull=True).all()
    dlog(f"Found {len(devices)} devices without location")
    for device in devices:
        if device.project_id:
            pid = device.project_id
        elif device.raw_hash:
            pid = device.raw_hash
        else:
            dlog(f"Skipping device {device.raw_hash} without project_id or raw_hash")
            continue

        if not isinstance(pid, int):
            try:
                pid = int(pid)
            except ValueError:
                dlog(f"Skipping device {device.raw_hash} with non-integer project_id: {pid}")
                continue

        location = ProgeoLocation.objects.filter(project_id=pid).first()
        if location:
            device.location = location
            device.save()
            dlog(f"Assigned location {location} to device {device.raw_hash}")


def fetch_koords():
    """Stores the koordinate table of every project from data-progeo.net
    (admin/bad.php?project_id=...) as media/setup/koords/<project_id>.json."""
    target_dir = os.path.join(settings.SETUP_DIR, "koords")
    os.makedirs(target_dir, exist_ok=True)
    project_ids = sorted(set(
        ProgeoLocation.objects.exclude(project_id__isnull=True).values_list("project_id", flat=True)
    ))
    ilog(f"Fetching koords for {len(project_ids)} projects into {target_dir}")

    stored, missing, failed = 0, [], []
    for project_id in project_ids:
        url = f"http://data-progeo.net/DB/admin/bad.php?project_id={project_id}"
        try:
            with urlopen(url, timeout=30) as response:
                rows = json.loads(response.read().decode("utf-8", errors="replace"))
        except HTTPError as exc:
            if exc.code == 404:
                missing.append(project_id)
            else:
                elog(f"Failed fetching koords for project {project_id}: {exc}")
                failed.append(project_id)
            continue
        except (URLError, OSError, ValueError) as exc:
            elog(f"Failed fetching koords for project {project_id}: {exc}")
            failed.append(project_id)
            continue

        if not isinstance(rows, list):
            elog(f"Unexpected koords payload for project {project_id}: {type(rows).__name__}")
            failed.append(project_id)
            continue

        # Write next to the target and swap, so a crash never leaves a half-written file.
        path = os.path.join(target_dir, f"{project_id}.json")
        with open(f"{path}.tmp", "w", encoding="utf-8") as file:
            json.dump(rows, file, ensure_ascii=False, indent=2)
        os.replace(f"{path}.tmp", path)
        stored += 1
        dlog(f"Stored {len(rows)} koords for project {project_id}")

        # The scale of the koords on the Lageplan (see koords_to_points).
        url = f"http://data-progeo.net/DB/upload/{project_id}/system/koordsys.txt"
        try:
            with urlopen(url, timeout=30) as response:
                koordsys = response.read().decode("utf-8", errors="replace")
        except OSError as exc:
            dlog(f"No koordsys for project {project_id}: {exc}")
            continue
        if _parse_koordsys(koordsys) is None:
            dlog(f"Unusable koordsys for project {project_id}: {koordsys[:80]!r}")
            continue
        with open(os.path.join(target_dir, f"{project_id}.koordsys.txt"), "w", encoding="utf-8") as file:
            file.write(koordsys)

    if missing:
        dlog(f"{len(missing)} projects without koord table: {missing}")
    if failed:
        elog(f"{len(failed)} projects failed: {failed}")
    ilog(f"Stored koords for {stored} projects")


# The legacy heatmap (showHeatmap.php, makeClipData.php) draws the koords into
# a 602 x 402 px frame, with the Lageplan PNG at its natural size in the top
# left corner.
LEGACY_FRAME = (602, 402)
# legacyPro intern/koordsys.txt, which script.php copies to every new project:
# x0, xmax, y0, ymax of the frame in m.
DEFAULT_KOORDSYS = (0.0, 60.2, 0.0, 40.2)


def _parse_koordsys(text):
    """(x0, xmax, y0, ymax) in m from a legacy koordsys.txt ("0,60.2,0,40.2"),
    None if unusable."""
    lines = (text or "").strip().splitlines()
    if not lines:
        return None
    try:
        x0, xmax, y0, ymax = (float(value) for value in lines[0].split(","))
    except ValueError:
        return None
    if xmax == x0 or ymax == y0:
        return None
    return x0, xmax, y0, ymax


def _koord_number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _koord_int(value):
    number = _koord_number(value)
    return int(number) if number is not None else 0


def _merge_koord_rows(project_id, rows):
    """({sensor: row}, [conflicting sensors]) - one koord row per sensor
    (feld_1), with its position parsed into "x"/"y".

    A koord table copied from a template (feld_5 = the template's project,
    mostly 5024) and filled in later holds the project's own rows and the
    template's side by side: the own row wins, then a placed one (not at
    0/0), then the first. Empty name/status/value of the winner are filled
    from the others. A sensor with two different positions of the same rank
    is a conflict (the winner is still the first). Rows without a sensor
    number (the all-zero rows) or position are dropped."""
    candidates = {}
    for index, row in enumerate(rows):
        if not isinstance(row, dict):
            continue
        sensor = _koord_int(row.get("feld_1"))
        x, y = _koord_number(row.get("feld_6")), _koord_number(row.get("feld_7"))
        if sensor < 1 or x is None or y is None:
            continue
        rank = (str(row.get("feld_5")) != str(project_id), x == 0 and y == 0)
        candidates.setdefault(sensor, []).append((rank, index, {**row, "x": x, "y": y}))

    merged, conflicts = {}, []
    for sensor, entries in candidates.items():
        entries.sort(key=lambda entry: entry[:2])
        rank, _index, best = entries[0]
        for field in ("name", "status", "value"):
            if best.get(field) in (None, ""):
                best[field] = next(
                    (row[field] for _, _, row in entries[1:] if row.get(field) not in (None, "")),
                    best.get(field),
                )
        if any(other_rank == rank and (row["x"], row["y"]) != (best["x"], best["y"])
               for other_rank, _, row in entries[1:]):
            conflicts.append(sensor)
        merged[sensor] = best
    return merged, sorted(conflicts)


def _koord_position(row, koordsys, image_size):
    """(nx, ny) of a koord row on the Lageplan image, ny = 0 at the top - the
    spot the legacy heatmap drew it: getMapData.php maps the koord (dm) into
    the frame by koordsys.txt (m), with y counted from the bottom."""
    x0, xmax, y0, ymax = koordsys
    width, height = image_size or LEGACY_FRAME
    frame_x = (row["x"] / 10 - x0) / (xmax - x0)
    frame_y = 1 - (row["y"] / 10 - y0) / (ymax - y0)
    return frame_x * LEGACY_FRAME[0] / width, frame_y * LEGACY_FRAME[1] / height


def _koord_location(project_id):
    """The location of a project; of the unnamed duplicates (see
    drop_duplicate_locations) the named one."""
    from django.db.models import F

    return (
        ProgeoLocation.objects.filter(project_id=project_id)
        .order_by(F("name").asc(nulls_last=True), "id").first()
    )


def koords_to_points(apply=False):
    """ProgeoMeasurePoints from the koord tables fetch_koords stored in
    media/setup/koords/<project_id>.json: feld_1 is the sensor (sensor_order -
    the legacy data position, i.e. pair index + 1 like the heatmap's pos),
    feld_6/feld_7 its position in dm, feld_8 the line (grid_y), feld_9 the
    sensor on it (grid_x); a status "individuell" carries the sensor's own
    alarm threshold in value. Positioned on the Lageplan fetched from
    data-progeo.net ("<project_id>.png"), where the legacy heatmap showed them.

    Existing points (by sensor_order) are only completed: an unplaced one
    (at 0/0 - a threshold or an OCR'd name only) gets the position, empty
    name/threshold are filled; a point placed elsewhere (wizard, CAD) keeps
    its position. Points of an earlier run (x/y = the raw koord) are moved
    to the current position - re-run after fetch_koords got a koordsys.txt
    or fetch_lageplan a plan. Read only unless `apply`."""
    from django.db import transaction

    from progeo.helper import plan_meters
    from progeo.helper.project_dbs import location_db, release_connection

    source_dir = os.path.join(settings.SETUP_DIR, "koords")
    project_ids = sorted(
        int(name[:-5]) for name in os.listdir(source_dir) if name.endswith(".json") and name[:-5].isdigit()
    ) if os.path.isdir(source_dir) else []
    ilog(f"{len(project_ids)} koord tables in {source_dir}{'' if apply else ' (dry run, use --apply)'}")

    totals = {"created": 0, "completed": 0, "kept": 0}
    without_location, without_plan, failed = [], [], []
    for project_id in project_ids:
        try:
            with open(os.path.join(source_dir, f"{project_id}.json"), encoding="utf-8") as file:
                rows = json.load(file)
        except (OSError, ValueError) as exc:
            elog(f"project {project_id}: unreadable koords: {exc}")
            failed.append(project_id)
            continue
        merged, conflicts = _merge_koord_rows(project_id, rows if isinstance(rows, list) else [])
        if not merged:
            continue
        location = _koord_location(project_id)
        if location is None:
            without_location.append(project_id)
            continue

        koordsys = None
        try:
            with open(os.path.join(source_dir, f"{project_id}.koordsys.txt"), encoding="utf-8") as file:
                koordsys = _parse_koordsys(file.read())
        except OSError:
            pass
        if koordsys is None:
            dlog(f"project {project_id}: no koordsys, using the default {DEFAULT_KOORDSYS}")
            koordsys = DEFAULT_KOORDSYS

        db_name = location_db(location, location.account)
        try:
            plans = list(ProgeoLageplan.objects.using(db_name).filter(location=location).order_by(*ProgeoLageplan.ORDER))
            plan = next((plan for plan in plans if plan.name == f"{project_id}.png"), plans[0] if plans else None)
            if plan is None:
                without_plan.append(project_id)
            image_size = plan_meters.image_size(plan) if plan else None

            existing = {}
            for point in ProgeoMeasurePoint.objects.using(db_name).filter(location=location).order_by("id"):
                existing.setdefault(point.sensor_order, point)

            created, completed, kept, off_plan = [], [], [], []
            for sensor, row in sorted(merged.items()):
                nx, ny = _koord_position(row, koordsys, image_size)
                if not (0 <= nx <= 1 and 0 <= ny <= 1):
                    off_plan.append(sensor)
                position = {
                    "x": row["x"], "y": row["y"], "nx": round(nx, 6), "ny": round(ny, 6),
                    "grid_x": _koord_int(row.get("feld_9")), "grid_y": _koord_int(row.get("feld_8")),
                }
                name = (row.get("name") or "").strip()[:100] or None
                threshold = _koord_number(row.get("value")) if row.get("status") == "individuell" else None

                point = existing.get(sensor)
                if point is None:
                    created.append(ProgeoMeasurePoint(
                        location_id=location.pk, lageplan_id=plan.pk if plan else None,
                        sensor_order=sensor, name=name, threshold=threshold, **position,
                    ))
                    continue

                fields = []
                # Unplaced, or placed by an earlier run (the raw koord position
                # in x/y) - then with the koordsys/Lageplan of now.
                from_koords = (point.x, point.y) == (position["x"], position["y"])
                if from_koords or not any((point.x, point.y, point.nx, point.ny)):
                    fields += [field for field, value in position.items() if getattr(point, field) != value]
                    for field in fields:
                        setattr(point, field, position[field])
                    if point.lageplan_id is None and plan:
                        point.lageplan_id = plan.pk
                        fields.append("lageplan")
                elif abs(point.nx - position["nx"]) > 0.01 or abs(point.ny - position["ny"]) > 0.01:
                    kept.append(sensor)
                if not point.name and name:
                    point.name = name
                    fields.append("name")
                if point.threshold is None and threshold is not None:
                    point.threshold = threshold
                    fields.append("threshold")
                if fields:
                    completed.append((point, fields))

            dlog(f"project {project_id}: {len(created)} new, {len(completed)} completed, "
                 f"{len(kept)} placed elsewhere (kept) points")
            if conflicts:
                elog(f"project {project_id}: sensors with two koord positions, took the first: {conflicts}")
            if off_plan:
                elog(f"project {project_id}: sensors off the Lageplan: {off_plan}")
            if apply:
                with transaction.atomic(using=db_name):
                    ProgeoMeasurePoint.objects.using(db_name).bulk_create(created)
                    for point, fields in completed:
                        point.save(using=db_name, update_fields=fields)
            totals["created"] += len(created)
            totals["completed"] += len(completed)
            totals["kept"] += len(kept)
        except Exception as exc:  # noqa: BLE001 - one failing project must not stop the others
            elog(f"project {project_id}: {exc}")
            failed.append(project_id)
        finally:
            release_connection(db_name)

    if without_location:
        dlog(f"{len(without_location)} koord tables without a location: {without_location}")
    if without_plan:
        dlog(f"{len(without_plan)} projects without a Lageplan (positioned on the legacy frame): {without_plan}")
    if failed:
        elog(f"{len(failed)} projects failed: {failed}")
    ilog(f"Points {'' if apply else 'to be '}created: {totals['created']}, completed: {totals['completed']}, "
         f"placed elsewhere (kept): {totals['kept']}")


def _lageplan_digest(lageplan):
    """sha256 of a Lageplan's file, None if it can't be read."""
    import hashlib

    from django.core.files.storage import FileSystemStorage

    if not lageplan.lageplan:
        return None
    try:
        with FileSystemStorage(location=settings.UPLOAD_DIR).open(lageplan.lageplan.name, "rb") as file:
            return hashlib.sha256(file.read()).hexdigest()
    except OSError:
        return None


def _is_lageplan_copy(lageplan, kept, project_id):
    """`lageplan` shows the same plan as one of `kept`: both are the
    data-progeo.net download fetch_lageplan stored as "<project_id>.png", or
    the files are identical."""
    fetched = f"{project_id}.png"
    if lageplan.name == fetched and any(other.name == fetched for other in kept):
        return True
    digest = _lageplan_digest(lageplan)
    return digest is not None and digest in {_lageplan_digest(other) for other in kept}


# How many of a device's newest measurements are searched for a reported
# sensor count (raw_data is parsed here, not queried).
SENSOR_COUNT_LOOKBACK = 20


def _positive_int(value):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return None
    return number if number >= 1 else None


def _reported_sensor_count(device, db):
    """(count, source) of a device without sensor_count: `sensors` of its
    newest sample (catch_live_data keeps the controller's report in
    raw_data), else of its provisioning token, else the number of measure
    points connected to it (ProgeoMeasurePoint.device: placed in the
    Lageplan wizard / CAD import); (None, None) if none of them."""
    from progeo.helper.device_commands import transfer_token

    newest = (
        ProgeoMeasurement.objects.using(db).filter(device_id=device.pk)
        .order_by("-pk").values_list("raw_data", flat=True)[:SENSOR_COUNT_LOOKBACK]
    )
    for raw_data in newest:
        if isinstance(raw_data, dict) and "sensors" in raw_data:
            count = _positive_int(raw_data["sensors"])
            if count:
                return count, "measurement"
    token = transfer_token(device)
    if token is not None and isinstance(token.raw_data, dict):
        count = _positive_int(token.raw_data.get("sensors"))
        if count:
            return count, "token"
    count = ProgeoMeasurePoint.objects.using(db).filter(device_id=device.pk).count()
    if count:
        return count, "measure_points"
    return None, None


SENSOR_COUNT_SOURCES = {
    "measurement": "from their newest sample",
    "token": "from their provisioning token",
    "measure_points": "from their connected measure points",
}


def sensor_count_from_samples(apply=False):
    """ProgeoDevice.sensor_count for the devices without one: the count the
    newer controllers (smartbox firmware, event "sample") report with every
    sample - catch_live_data kept it only in the measurement's
    raw_data["sensors"] - else the count of their provisioning token, else
    the number of measure points connected to them. Devices that have one
    (e.g. the legacy GPRS controllers) are left alone, as are devices
    without any source - the report says how many still have none. Read only
    unless `apply`."""
    from collections import Counter

    from progeo.helper.project_dbs import release_connection
    from progeo.tasks import _task_databases

    filled = dict.fromkeys(SENSOR_COUNT_SOURCES, 0)
    unknown = []
    remaining_by_type = Counter()
    for db in _task_databases():
        try:
            left_types = []
            for device in ProgeoDevice.objects.using(db).filter(sensor_count__isnull=True).order_by("pk"):
                count, source = _reported_sensor_count(device, db)
                if count is None:
                    unknown.append(f"{device.raw_hash} ({db}, {device.type or 'no type'})")
                    left_types.append(device.type)
                    continue
                filled[source] += 1
                ilog(f"device #{device.pk} {device.raw_hash} ({db}): sensor_count -> {count} (from its {source})")
                if apply:
                    ProgeoDevice.objects.using(db).filter(pk=device.pk, sensor_count__isnull=True).update(
                        sensor_count=count
                    )
            # Still unset - applied: counted in the database (also what changed meanwhile).
            if apply:
                left_types = ProgeoDevice.objects.using(db).filter(sensor_count__isnull=True).values_list(
                    "type", flat=True
                )
            remaining_by_type.update(kind or "no type" for kind in left_types)
        finally:
            release_connection(db)
    if unknown:
        dlog(f"{len(unknown)} devices without any sensor count source, left alone: {unknown}")
    total = sum(filled.values())
    sources = ", ".join(f"{filled[key]} {text}" for key, text in SENSOR_COUNT_SOURCES.items())
    ilog(f"{total} devices {'updated' if apply else 'to update (dry run, use --apply)'} ({sources})")
    remaining = sum(remaining_by_type.values())
    by_type = ", ".join(f"{kind}: {number}" for kind, number in remaining_by_type.most_common())
    ilog(f"{remaining} devices {'still' if apply else 'would still be'} without a sensor_count"
         f"{f' ({by_type})' if by_type else ''}")
    return {**filled, "unknown": unknown, "remaining": remaining, "remaining_by_type": dict(remaining_by_type)}


# Why hardware_from_project_type leaves a device without model alone - in
# the order the reasons are checked.
HARDWARE_LEFT_ALONE = {
    "not_pair": "not a pair device (smartex io, IMEI, RS485 sensor)",
    "no_location": "without location",
    "no_model_type": "their location's project type names no model",
    "climate_type": "on a smartex io location (climate sensors, no pair controller)",
    "no_custom_name": "without custom name (mac) - their display_name would turn from the hash into the model",
}


def _location_source(db):
    """The database a device's location (project_type) is read from: the
    project databases only hold a mirror of ProgeoLocation
    (project_dbs.mirrored_models), copied after each save in "default"
    (project_db_signals) - a failed copy or a queryset update leaves it
    behind until sync_default repairs it. So "default" is the source of a
    project database; "default" itself and the demo database hold their own
    locations."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.helper.project_dbs import is_project_alias

    return DEFAULT_DB_ALIAS if is_project_alias(db) else db


def _project_type_model(project_type):
    """The model a location's project type names ("smartex dm"), read like
    the provisioning (device_provisioning.default_model) and the ML export
    (measure_events.scenes.product_of) do; None for the types that name no
    device (device_provisioning._NO_MODEL_TYPES, unknown values)."""
    from progeo.helper.device_provisioning import _LOCATION_TYPES, _NO_MODEL_TYPES, ascii_model

    if project_type not in _LOCATION_TYPES.values or project_type in _NO_MODEL_TYPES:
        return None
    return ascii_model(_LOCATION_TYPES(project_type).label)


def _hardware_blank():
    from django.db.models import Q

    return Q(hardware__isnull=True) | Q(hardware__regex=r"^\s*$")


def _hardware_left_alone(device, project_type, located):
    """The HARDWARE_LEFT_ALONE reason for a device without model, None if it
    gets the model of its location's project type."""
    from progeo.helper.device_overview import RS485_HASH_RE
    from progeo.helper.measure_events.store import is_pair_device

    if not is_pair_device(device) or RS485_HASH_RE.search((device.raw_hash or "").strip()):
        return "not_pair"
    if not located:
        return "no_location"
    if project_type == ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_IO:
        return "climate_type"
    if _project_type_model(project_type) is None:
        return "no_model_type"
    if not device.mac:  # the same test as ProgeoDevice.display_name
        return "no_custom_name"
    return None


def hardware_from_project_type(apply=False):
    """ProgeoDevice.hardware - the product model (device_overview.device_model)
    - for the pair devices without one (older smartboxes, legacy GPRS
    controllers): the model their location's project type names, as the
    provisioning gives a new controller (device_provisioning.default_model)
    and the ML export derives it (measure_events.scenes.product_of). The
    project type is read from the location in "default" (_location_source);
    where a project database's mirror disagrees, the report names it.

    Left alone (HARDWARE_LEFT_ALONE, counted in the report): devices with a
    hardware (never overwritten); devices that measure no pairs (smartex io,
    IMEI, RS485 sensors - their hardware is a sensor name like "7067_S1");
    devices without location or whose project type names no model
    (Unknown, Development, Versuchsprojekte, Sonstige); pair devices on a
    smartex io location (that product is the climate sensors - the model
    would be wrong for a pair controller); and devices without custom name
    (mac): ProgeoDevice.display_name is "mac or hardware or raw_hash", so the
    model would replace their hash as their name in the alarm mails and
    lists, the Lageplan and climate chart labels, the analysis lanes and the
    Lageplan wizard - several controllers of a location would all be called
    "smartex dm". The report says which model those would get. Nothing else
    reads hardware in a way the model changes: commands need the new hash
    schema, firmware updates a reported firmware_bundle, and the M5
    detection is "M5 AIN4", which no project type names.

    Read only unless `apply`."""
    from collections import Counter

    from progeo.helper.project_dbs import release_connection
    from progeo.tasks import _task_databases

    filled = Counter()
    left = dict.fromkeys(HARDWARE_LEFT_ALONE, 0)
    unnamed_models = Counter()
    mismatches = []
    for db in _task_databases():
        try:
            devices = list(
                ProgeoDevice.objects.using(db).filter(_hardware_blank())
                .only("pk", "raw_hash", "type", "mac", "hardware", "location_id").order_by("pk")
            )
            if not devices:
                continue
            location_ids = {device.location_id for device in devices if device.location_id}
            source = _location_source(db)
            types = dict(
                ProgeoLocation.objects.using(source).filter(pk__in=location_ids).values_list("pk", "project_type")
            )
            mirrored = types if source == db else dict(
                ProgeoLocation.objects.using(db).filter(pk__in=location_ids).values_list("pk", "project_type")
            )
            for device in devices:
                located = device.location_id in types
                project_type = types.get(device.location_id)
                if located and mirrored.get(device.location_id) != project_type:
                    mismatches.append(f"location #{device.location_id} ({db}: {mirrored.get(device.location_id)}, "
                                      f"{source}: {project_type})")
                    dlog(f"device #{device.pk} {device.raw_hash} ({db}): its location #{device.location_id} has "
                         f"project_type {mirrored.get(device.location_id)} there, {project_type} in {source} - "
                         f"{source} counts")
                reason = _hardware_left_alone(device, project_type, located)
                model = _project_type_model(project_type)
                if reason is not None:
                    left[reason] += 1
                    if reason == "no_custom_name":
                        unnamed_models[model] += 1
                    dlog(f"device #{device.pk} {device.raw_hash} ({db}, {device.type or 'no type'}, "
                         f"project_type {project_type}): left alone - {HARDWARE_LEFT_ALONE[reason]}")
                    continue
                filled[model] += 1
                ilog(f"device #{device.pk} {device.raw_hash} ({db}, {device.type or 'no type'}): "
                     f"hardware -> {model!r} (project_type {project_type} of location #{device.location_id})")
                if apply:
                    ProgeoDevice.objects.using(db).filter(_hardware_blank(), pk=device.pk).update(hardware=model)
        finally:
            release_connection(db)
    total = sum(filled.values())
    models = ", ".join(f"{model}: {number}" for model, number in filled.most_common())
    ilog(f"{total} devices {'updated' if apply else 'to update (dry run, use --apply)'}"
         f"{f' ({models})' if models else ''}")
    reasons = ", ".join(f"{left[key]} {text}" for key, text in HARDWARE_LEFT_ALONE.items() if left[key])
    ilog(f"{sum(left.values())} devices without hardware left alone{f' ({reasons})' if reasons else ''}")
    if unnamed_models:
        would = ", ".join(f"{model}: {number}" for model, number in unnamed_models.most_common())
        ilog(f"the {left['no_custom_name']} devices without custom name would get: {would}")
    if mismatches:
        ilog(f"{len(mismatches)} devices whose location's project_type differs between its project database "
             f"and \"default\" (\"default\" counts): {mismatches}")
    return {"filled": dict(filled), "left": left, "unnamed_models": dict(unnamed_models), "mismatches": mismatches}


def unknown_db_devices(apply=False):
    """The devices of the "unknown" project database that belong to a project
    (their location's, or - without location - the one of their project_id /
    numeric raw_hash): moved with their measurements, alarms, commands and
    noise profiles into the project's database (helper/project_db_move.py).
    Devices without a project stay. Read only unless `apply`."""
    from progeo.helper.project_db_move import (
        move_device,
        orphaned_measurements,
        unknown_devices,
    )
    from progeo.helper.project_dbs import project_alias, split_enabled
    from progeo.v1.models import NotificationCase

    if not split_enabled():
        elog("PROJECT_DB_SPLIT is off - there is no \"unknown\" database to clean up")
        return {}
    devices = unknown_devices()
    movable = [device for device in devices if device.movable]
    for device in devices:
        span = f"{device.first:%Y-%m-%d} .. {device.last:%Y-%m-%d}" if device.measurements else "-"
        target = f"-> project {device.project_id} (location #{device.target_location_id})" if device.movable else "stays"
        notes = f" [{'; '.join(device.notes)}]" if device.notes else ""
        ilog(f"device #{device.pk} {device.raw_hash} ({device.type or '?'}, location #{device.location_id}): "
             f"{device.measurements} measurements {span}, {device.alarms} alarms - {target}: {device.reason}{notes}")

    moved, failed = [], []
    if apply:
        for device in movable:
            try:
                moved.append((device.pk, move_device(device)))
            except Exception as exc:  # noqa: BLE001 - one device must not stop the others
                elog(f"device #{device.pk} ({device.raw_hash}) not moved: {exc!r}")
                failed.append(device.pk)

    orphans = orphaned_measurements()
    cases = NotificationCase.objects.filter(db=project_alias(None), state=NotificationCase.State.OPEN).count()
    ilog(f"{len(devices)} devices in {project_alias(None)}: {len(movable)} "
         f"{'moved' if apply else 'to move (dry run, use --apply)'}"
         f"{f' ({len(failed)} failed: {failed})' if failed else ''}, {len(devices) - len(movable)} stay; "
         f"{orphans} measurements there without device, {cases} open escalation cases on it")
    return {"devices": len(devices), "movable": len(movable), "moved": moved, "failed": failed,
            "orphaned_measurements": orphans, "open_cases": cases}


def drop_duplicate_locations(apply=False):
    """The unnamed duplicate locations ("📐 Location None ✓" in the admin).
    merge_duplicate_locations skips a project as a conflict when both of its
    locations have a Lageplan - and fetch_lageplan gave every duplicate a copy
    of its project's plan. Deletes those copies (not one with measure points
    on it), in the project database and default, then merges the duplicates
    into the named location. Read only unless `apply`."""
    from django.core.management import call_command
    from django.core.management.base import CommandError
    from django.db import DEFAULT_DB_ALIAS
    from django.db.models import Count

    from progeo.helper.project_dbs import (
        existing_project_aliases,
        project_alias,
        register_project_db,
        release_connection,
    )
    from progeo.management.commands.merge_duplicate_locations import (
        Command as MergeCommand,
    )

    duplicates = (
        ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).exclude(project_id__isnull=True)
        .values("project_id").annotate(n=Count("id")).filter(n__gt=1).order_by("project_id")
    )
    project_ids = [row["project_id"] for row in duplicates]
    existing = set(existing_project_aliases(refresh=True))
    planner = MergeCommand()
    ilog(f"{len(project_ids)} projects with duplicate locations{'' if apply else ' (dry run, use --apply)'}")

    mergeable, by_hand = [], []
    for project_id in project_ids:
        alias = project_alias(project_id)
        databases = ([register_project_db(alias)] if alias in existing else []) + [DEFAULT_DB_ALIAS]
        try:
            plan = planner._plan(project_id, databases)
            if ProgeoMeasurePoint.__name__ in plan["conflict"]:
                by_hand.append(project_id)
                continue
            keeper, others = plan["keeper"], [location.pk for location in plan["others"]]
            copies = {}
            if plan["conflict"]:
                for database in databases:
                    kept = list(ProgeoLageplan.objects.using(database).filter(location_id=keeper.pk))
                    copies[database] = [
                        lageplan.pk
                        for lageplan in ProgeoLageplan.objects.using(database).filter(location_id__in=others)
                        if _is_lageplan_copy(lageplan, kept, project_id)
                        and not ProgeoMeasurePoint.objects.using(database).filter(lageplan_id=lageplan.pk).exists()
                    ]
                # Every Lageplan of the duplicates must be a copy, else the merge still refuses.
                remaining = max(
                    ProgeoLageplan.objects.using(database).filter(location_id__in=others)
                    .exclude(pk__in=copies[database]).count()
                    for database in databases
                )
                if remaining:
                    by_hand.append(project_id)
                    continue
            ilog(f"project {project_id}: keep #{keeper.pk} {keeper.name!r}, drop locations {others} "
                 f"and their copied lageplans {sorted({pk for pks in copies.values() for pk in pks})}")
            if apply:
                for database, pks in copies.items():
                    # The files stay: the kept Lageplan may share them.
                    ProgeoLageplan.objects.using(database).filter(pk__in=pks).delete()
            mergeable.append(project_id)
        finally:
            for database in databases:
                release_connection(database)

    if by_hand:
        elog(f"{len(by_hand)} projects left alone (their duplicate has its own Lageplan or measure points - "
             f"merge by hand): {by_hand}")
    if apply and mergeable:
        try:
            call_command("merge_duplicate_locations", projects=mergeable, apply=True)
        except CommandError as exc:
            elog(f"merge_duplicate_locations: {exc}")
    ilog(f"{len(mergeable)} projects {'merged' if apply else 'to merge'}")


# A table naming dm sensors ("dm 1", "DM-Sensor 3", "dm12") belongs to a
# smartex dm project - its location is not set to smartex is.
DM_SENSOR_RE = re.compile(r"\bdm(?:\b|\d)", re.IGNORECASE)


def _placeholder_tables(path):
    """The tables of a placeholder Lageplan at `path` (no drawing, only the
    legend table - plan_detect.placeholder_tables), [] for any other plan or
    a file that is no image."""
    from progeo.helper import plan_detect

    try:
        return plan_detect.placeholder_tables(plan_detect.load_plan_image(path))
    except plan_detect.PlanDetectError:
        return []


def _table_rows(path, tables):
    """The rows (sensor number or None, name) of `tables` read by OCR (as
    auto_lageplans --tables) - [] without OCR."""
    from progeo.helper import plan_ocr

    lang = plan_ocr.ocr_languages()
    if not lang:
        return []
    rows = []
    for table in tables:
        try:
            rows.extend(plan_ocr.read_table_rows(path, table, lang))
        except Exception as exc:  # noqa: BLE001 - one unreadable table must not stop the plan
            dlog(f"Could not read a table of {path}: {exc}")
    return rows


def _remove_lageplan_file(name):
    """Deletes the Lageplan file `name` (relative to UPLOAD_DIR) - not a demo
    plan's (shared by the demos of every database)."""
    from progeo.helper.demo import DEMO_LAGEPLAN_PREFIX_REL

    if not name or name.startswith(DEMO_LAGEPLAN_PREFIX_REL):
        return
    root = os.path.realpath(settings.UPLOAD_DIR)
    path = os.path.realpath(os.path.join(root, name))
    if not path.startswith(root + os.sep) or not os.path.isfile(path):
        return
    try:
        os.remove(path)
        dlog(f"Removed the Lageplan file {path}")
    except OSError as exc:
        elog(f"Could not remove the Lageplan file {path}: {exc}")


def drop_is_plans(apply=False):
    """The placeholder Lageplans (no drawing, only the legend table of the
    measure points - plan_detect.placeholder_tables) in default and every
    project database: deletes the plan and its image file. The measure
    points stay (without a plan - they show on the location's main plan) and
    get the names of the table's rows (OCR). A location of type Unknown whose
    table names no dm sensors becomes smartex is, its devices' model
    (hardware) "smartex is"; other locations keep their type (reported).
    Image files no plan uses any more that show a placeholder (left by a run
    that stopped) are removed too. Read only unless `apply`."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.helper.cacher import forget_location_answers
    from progeo.helper.project_dbs import (
        existing_project_aliases,
        register_project_db,
        release_connection,
    )
    from progeo.management.commands.auto_lageplans import _plan_path

    databases = [DEFAULT_DB_ALIAS, *existing_project_aliases(refresh=True)]
    ilog(f"Looking for placeholder Lageplans (only a legend table) in {len(databases)} database(s)"
         f"{'' if apply else ' (dry run, use --apply)'}")

    plans, typed, unnamed, kept_type, failed = 0, 0, set(), set(), []
    # Every file a plan (still) uses, over all databases - for the orphan sweep.
    referenced, complete = set(), True
    for database in databases:
        if database != DEFAULT_DB_ALIAS:
            register_project_db(database)
        try:
            for plan in ProgeoLageplan.objects.using(database).select_related("location").order_by("pk"):
                path = _plan_path(plan)
                tables = _placeholder_tables(path) if path else []
                if not tables:
                    continue
                plans += 1
                try:
                    typed += _drop_placeholder(database, plan, path, tables, apply, unnamed, kept_type)
                except Exception as exc:  # noqa: BLE001 - one failing plan must not stop the others
                    elog(f"{database}: plan {plan.pk}: {exc}")
                    failed.append(f"{database}:{plan.pk}")
            referenced |= set(ProgeoLageplan.objects.using(database).values_list("lageplan", flat=True))
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"{database}: {exc}")
            complete = False
        finally:
            release_connection(database)

    orphans = _placeholder_orphans(referenced) if complete else []
    if not complete:
        elog("Not every database could be read - no sweep for orphaned placeholder files")
    for name in orphans:
        ilog(f"orphaned placeholder file {name} (no plan uses it): {'removed' if apply else 'remove'}")
        if apply:
            _remove_lageplan_file(name)

    if apply and plans:
        forget_location_answers()
    if unnamed:
        elog(f"{len(unnamed)} project(s) whose table gave no names - name their measure points by hand: "
             f"{sorted(unnamed, key=str)}")
    if kept_type:
        ilog(f"{len(kept_type)} project(s) kept their type (known already, or dm sensors in the table): "
             f"{sorted(kept_type, key=str)}")
    if failed:
        elog(f"{len(failed)} plan(s) failed: {failed}")
    ilog(f"{plans} placeholder Lageplan(s) {'deleted' if apply else 'to delete'}"
         f"{f', {typed} location(s) set to smartex is' if apply else ''}, "
         f"{len(orphans)} orphaned placeholder file(s) {'removed' if apply else 'to remove'}")


def _placeholder_orphans(referenced):
    """The files in UPLOAD_DIR/lageplan/ that no plan uses (`referenced`:
    the files of every plan in every database) and that show a placeholder -
    left by an earlier run that stopped before removing them."""
    from progeo.helper.demo import DEMO_LAGEPLAN_PREFIX_REL

    directory = os.path.join(settings.UPLOAD_DIR, "lageplan")
    if not os.path.isdir(directory):
        return []
    orphans = []
    for file in sorted(os.listdir(directory)):
        name = f"lageplan/{file}"
        path = os.path.join(directory, file)
        if (name in referenced or name.startswith(DEMO_LAGEPLAN_PREFIX_REL) or not os.path.isfile(path)
                or not _placeholder_tables(path)):
            continue
        orphans.append(name)
    return orphans


def _drop_placeholder(database, plan, path, tables, apply, unnamed, kept_type):
    """One placeholder plan (drop_is_plans) - 1 if its location was set to
    smartex is, else 0."""
    from django.db import DEFAULT_DB_ALIAS, transaction

    from progeo.helper import plan_ocr
    from progeo.helper.device_provisioning import ascii_model
    from progeo.helper.project_dbs import (
        existing_project_aliases,
        project_alias,
        register_project_db,
        release_connection,
    )

    types = ProgeoLocation.PROJECT_TYPE_CHOICES
    location, file_name = plan.location, plan.lageplan.name
    points = list(ProgeoMeasurePoint.objects.using(database).filter(location=location).order_by("id"))
    rows = _table_rows(path, tables)
    names = {
        pk: name.strip()[:100]
        for pk, name in plan_ocr.names_for_points(rows, [(point.pk, point.sensor_order) for point in points]).items()
        if name and name.strip()
    }
    if points and not names:
        unnamed.add(location.project_id)
    # The type lives in default - save() mirrors it into the project database.
    stored = ProgeoLocation.objects.using(DEFAULT_DB_ALIAS).filter(pk=location.pk).first() or location
    dm_table = any(DM_SENSOR_RE.search(name) for _number, name in rows)
    # smartex is already: from this plan's copy in another database - its devices here still follow.
    set_is = stored.project_type in (None, types.UNKNOWN, types.SMARTEX_IS) and not dm_table
    if not set_is:
        kept_type.add(location.project_id)
    order_of = {point.pk: point.sensor_order for point in points}
    devices = ProgeoDevice.objects.using(database).filter(location=location)
    type_note = (
        "set smartex is" if set_is
        else "type kept (table names dm sensors)" if dm_table
        else f"type kept ({types(stored.project_type).label})" if stored.project_type in types.values
        else "type kept"
    )
    ilog(f"{database}: plan {plan.pk} ({plan.name or file_name}) of location {location.pk} "
         f"(project {location.project_id}, {location.name!r}): delete, {type_note}, "
         f"{devices.count()} device(s), measure points {sorted(order_of.values())}, names: "
         + ("; ".join(f"{order_of[pk]}={name}" for pk, name in sorted(
             names.items(), key=lambda item: order_of[item[0]])) or "none"))
    if not apply:
        return 0

    with transaction.atomic(using=database):
        # The points on the plan would go with it (CASCADE) - they stay, without a plan.
        ProgeoMeasurePoint.objects.using(database).filter(lageplan=plan).update(lageplan=None)
        plan.delete(using=database)
        if set_is:
            # update(): saving a device in default may start a project database (project_db_signals).
            devices.update(hardware=ascii_model(types.SMARTEX_IS.label))  # "smartex is", as device_model() knows
        for point in points:
            if point.pk in names and point.name != names[point.pk]:
                point.name = names[point.pk]
                point.save(using=database, update_fields=["name"])
    # The file now, not at the end of the run - a run that stops must not leave it behind. Only
    # plans of the same project share it: in default, this database and the project's own.
    sharing = {DEFAULT_DB_ALIAS, database}
    opened = None
    if location.project_id is not None:
        alias = project_alias(location.project_id)
        if alias not in sharing and alias in existing_project_aliases():
            opened = register_project_db(alias)
            sharing.add(opened)
    try:
        if not any(ProgeoLageplan.objects.using(db).filter(lageplan=file_name).exists() for db in sharing):
            _remove_lageplan_file(file_name)
    finally:
        if opened:
            release_connection(opened)
    if set_is and stored.project_type != types.SMARTEX_IS:
        stored.project_type = types.SMARTEX_IS
        stored.save(using=stored._state.db, update_fields=["project_type"])
        return 1
    return 0


def clean_heat_limits(apply=False, databases=None):
    """The heat limitations the automatic detection made of sensor symbols
    (helper/auto_heat_limits.clean_symbol_areas) in default and every project
    database - before plan_detect.MIN_OUTLINE_SHARE a plan drawing each point
    sensor as a filled arrowhead got one area per sensor. A plan with only
    automatic areas is detected again, otherwise only those areas go;
    hand-made areas stay. Read only unless `apply`. Returns the counts."""
    from django.db import DEFAULT_DB_ALIAS

    from progeo.helper.auto_heat_limits import clean_symbol_areas
    from progeo.helper.project_dbs import (
        existing_project_aliases,
        is_project_alias,
        register_project_db,
        release_connection,
    )

    if databases is None:
        databases = [DEFAULT_DB_ALIAS, *existing_project_aliases(refresh=True)]
    ilog(f"Looking for heat limitations made of sensor symbols in {len(databases)} database(s)"
         f"{'' if apply else ' (dry run, use --apply)'}")

    totals = {"plans": 0, "areas_before": 0, "areas_after": 0, "failed": []}
    for database in databases:
        project_db = is_project_alias(database)
        if project_db:
            register_project_db(database)
        try:
            plans = (ProgeoLageplan.objects.using(database).select_related("location")
                     .exclude(heat_limitations=[]).order_by("pk"))
            for plan in plans:
                try:
                    result = clean_symbol_areas(plan, database, apply=apply)
                except Exception as exc:  # noqa: BLE001 - one failing plan must not stop the others
                    elog(f"{database}: plan {plan.pk}: {exc}")
                    totals["failed"].append(f"{database}:{plan.pk}")
                    continue
                if result is None:
                    continue
                totals["plans"] += 1
                totals["areas_before"] += result.before
                totals["areas_after"] += result.after
                location = plan.location
                ilog(f"{database}: plan {plan.pk} of location {location.pk if location else '-'} "
                     f"(project {location.project_id if location else '-'}): {result.before} -> {result.after} "
                     f"area(s), {result.how}{f' ({result.note})' if result.note else ''}"
                     f"{'' if apply else ' - dry run'}")
        except Exception as exc:  # noqa: BLE001 - one failing database must not stop the others
            elog(f"{database}: {exc}")
            totals["failed"].append(database)
        finally:
            if project_db:
                release_connection(database)

    if totals["failed"]:
        elog(f"{len(totals['failed'])} failed: {totals['failed']}")
    ilog(f"{totals['plans']} plan(s) {'cleaned' if apply else 'to clean'}: "
         f"{totals['areas_before']} -> {totals['areas_after']} heat limitation(s)")
    return totals


class Command(BaseCommand):
    help = (
        'Patches for live data. Selects the patch to run with -p/--patch.\n\n'
        'Available patches:\n'
        '  fix_dragino_usage         backfill last_updated / resistances for a dragino device\n'
        '  fetch_legacy_data         fetch legacy measurement data (dry run)\n'
        '  fetch_device_locations    assign locations to devices without one\n'
        '  fetch_lageplan            download lageplan images for locations without one\n'
        '  fetch_koords              store each project\'s koord table as media/setup/koords/<id>.json\n'
        '  koords_to_points          create / complete the measure points from those koord tables\n'
        '                            - read only unless --apply\n'
        '  drop_duplicate_locations  remove the unnamed duplicate locations and their copied\n'
        '                            lageplans ("Location None") - read only unless --apply\n'
        '  drop_is_plans             delete the placeholder Lageplans (no drawing, only a legend table)\n'
        '                            and their images, name the measure points from the table, set\n'
        '                            Unknown locations (no dm sensors) and their devices to smartex is\n'
        '                            - read only unless --apply\n'
        '  sensor_count_from_samples sensor_count of the devices without one: newest sample\'s raw_data,\n'
        '                            else provisioning token, else connected measure points; reports how\n'
        '                            many remain unset - read only unless --apply\n'
        '  unknown_db_devices        move the devices of the "unknown" project database that belong to a\n'
        '                            project (location / project_id / numeric raw_hash) with their\n'
        '                            measurements and alarms into its database - read only unless --apply\n'
        '  clean_heat_limits         remove the automatic heat limitations made of sensor symbols (one\n'
        '                            tiny area per sensor): plans with only automatic areas are detected\n'
        '                            again, hand-made areas stay - read only unless --apply\n'
        '  airtable_fill_missing     fill the empty fields of the existing locations (name, Airtable link,\n'
        '                            product while Unknown, street/PLZ/city, position) from their Airtable\n'
        '                            project in "Messeinheit und Inbetriebnahme", "Projektabschluss" or\n'
        '                            "Abgerechnet / In Betreuung" - nothing is overwritten; read only\n'
        '                            unless --apply\n'
        '  english_abroad            set the language of the locations whose position lies outside the\n'
        '                            rectangle around Germany to English - a chosen language is kept,\n'
        '                            locations without a position are left alone; read only unless --apply\n'
        '  enable_rain_check         switch the rain check on for every location with a valid position\n'
        '                            (not 0/0, on the globe), then read the rain of the last 30 days for\n'
        '                            all rain-check locations - read only unless --apply\n'
        '  dragino_import            create the Dragino PS-NB sensors taken over from the old system\n'
        '                            (helper/dragino.py DRAGINO_DEVICES) and import their packets from its\n'
        '                            log dragino.txt (downloaded, or --source <file>); corrects the times\n'
        '                            of the stored ones - read only unless --apply\n\n'
        'Examples:\n'
        '  python manage.py patch_live --patch fix_dragino_usage\n'
        '  python manage.py patch_live --patch fetch_legacy_data\n'
        '  python manage.py patch_live --patch fetch_device_locations\n'
        '  python manage.py patch_live --patch fetch_lageplan\n'
        '  python manage.py patch_live --patch fetch_koords\n'
        '  python manage.py patch_live --patch koords_to_points [--apply]\n'
        '  python manage.py patch_live --patch drop_duplicate_locations [--apply]\n'
        '  python manage.py patch_live --patch drop_is_plans [--apply]\n'
        '  python manage.py patch_live --patch sensor_count_from_samples [--apply]\n'
        '  python manage.py patch_live --patch hardware_from_project_type [--apply]\n'
        '  python manage.py patch_live --patch unknown_db_devices [--apply]\n'
        '  python manage.py patch_live --patch clean_heat_limits [--apply]\n'
        '  python manage.py patch_live --patch airtable_fill_missing [--apply]\n'
        '  python manage.py patch_live --patch english_abroad [--apply]\n'
        '  python manage.py patch_live --patch enable_rain_check [--apply]\n'
        '  python manage.py patch_live --patch dragino_import [--source dragino.txt] [--apply]'
    )

    def add_arguments(self, parser):
        parser.add_argument("-p", "--patch",
                            help="Select a patch to run",
                            default=None)
        parser.add_argument("--apply", action="store_true",
                            help="drop_duplicate_locations, drop_is_plans, koords_to_points, "
                                 "sensor_count_from_samples, hardware_from_project_type, unknown_db_devices, "
                                 "clean_heat_limits, "
                                 "airtable_fill_missing, english_abroad, enable_rain_check, dragino_import: "
                                 "change the data (default: only report)")
        parser.add_argument("--source", default=None,
                            help="dragino_import: a local copy of dragino.txt (default: download it)")




    def handle(self, *args, **options):

        patch = options.get("patch")

        if patch == "fetch_legacy_data":
            fetch_legacy_data(dry_run=True)

        if patch == "fetch_device_locations":
            fetch_device_locations()

        if patch == "drop_duplicate_locations":
            drop_duplicate_locations(apply=options["apply"])

        if patch == "drop_is_plans":
            drop_is_plans(apply=options["apply"])


        if patch == "sensor_count_from_samples":
            sensor_count_from_samples(apply=options["apply"])

        if patch == "hardware_from_project_type":
            hardware_from_project_type(apply=options["apply"])

        if patch == "unknown_db_devices":
            unknown_db_devices(apply=options["apply"])

        if patch == "clean_heat_limits":
            clean_heat_limits(apply=options["apply"])

        if patch == "airtable_fill_missing":
            from progeo.helper.airtable_locations import (
                AirtableSyncError,
                fill_missing_from_airtable,
            )

            try:
                fill_missing_from_airtable(apply=options["apply"])
            except AirtableSyncError as exc:
                elog(str(exc))

        if patch == "english_abroad":
            from progeo.helper.location_language import english_abroad

            english_abroad(apply=options["apply"])

        if patch == "enable_rain_check":
            from progeo.helper.weather import enable_rain_check

            enable_rain_check(apply=options["apply"])

        if patch == "dragino_import":
            from progeo.helper.dragino import (
                DRAGINO_LOG_URL,
                fetch_dragino_log,
                import_dragino_log,
            )

            source = options.get("source")
            try:
                if source:
                    with open(source, encoding="utf-8", errors="replace") as log_file:
                        text = log_file.read()
                else:
                    text = fetch_dragino_log()
            except (OSError, HTTPError, URLError) as exc:
                elog(f"dragino_import: cannot read {source or DRAGINO_LOG_URL}: {exc}")
            else:
                import_dragino_log(text, apply=options["apply"])

        if patch == "fetch_koords":
            fetch_koords()

        if patch == "koords_to_points":
            koords_to_points(apply=options["apply"])

        if patch == "fetch_lageplan":
            # Not for a project that has a Lageplan on another location already:
            # that gave every unnamed duplicate a copy (drop_duplicate_locations).
            planned = ProgeoLageplan.objects.exclude(location__project_id__isnull=True).values("location__project_id")
            locations = ProgeoLocation.objects.filter(lageplans__isnull=True).exclude(project_id__in=planned).all()
            for location in locations:
                url = f"http://data-progeo.net/DB/upload/{location.project_id}/system/{location.project_id}.png"
                try:
                    with urlopen(url, timeout=1) as response:
                        content = response.read()
                except HTTPError as exc:
                    if exc.code == 404:
                        dlog(f"No lageplan found for project {location.project_id}")
                    else:
                        dlog(f"Failed fetching lageplan for project {location.project_id}: {exc}")
                    continue
                except URLError as exc:
                    dlog(f"Failed fetching lageplan for project {location.project_id}: {exc}")
                    continue

                if not content:
                    dlog(f"Empty lageplan response for project {location.project_id}")
                    continue

                # A bulk download: no Auto-Repair moving the points of existing locations.
                save_lageplan_upload(location, content, f"{location.project_id}.png", auto_repair=False)
                dlog(f"Fetched lageplan for project {location.project_id}")

        if patch == "fix_unknown_location":

            devices = ProgeoDevice.objects.filter(project_id__isnull=True).all()
            for device in devices:
                project_id = device.raw_hash
                try:
                    location = ProgeoLocation.objects.filter(project_id=device.raw_hash).first()
                    if location:
                        device.location = location
                        device.project_id = project_id
                        device.save()
                        ilog(f"Updated device {device.id} with project_id {project_id} and location {location.id}")
                except ValueError as exc:
                    elog(f"Failed to update device {device.id} with project_id {project_id}: {exc}")

            locations = ProgeoLocation.objects.filter(project_id__isnull=True).all()
            for location in locations:
                devices = ProgeoDevice.objects.filter(location=location).all()
                for device in devices:
                    if not device.project_id:
                        measurement = ProgeoMeasurement.objects.filter(device=device, project_id__isnull=True).first()
                        dlog(f"Device {device.id} has no project_id, skipping | {measurement}")

                        if not measurement:
                            continue
                        project_id = measurement.project_id
                    else:
                        project_id = device.project_id

                    if not project_id:
                        dlog(f"No project_id found for device {device.id}, skipping")
                        continue

                    dlog(f"Attempting to update location for device {project_id}")
                    try:
                        device.location = ProgeoLocation.objects.get(project_id=project_id)
                        device.save()
                        ilog(f"Updated location for device {project_id}")
                    except ProgeoLocation.DoesNotExist:
                        dlog(f"No location found for project {project_id}")

        dlog("DONE!")
