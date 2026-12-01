"""
DWG/DXF measure point import as a background job: reading a big CAD file can
take longer than nginx waits for an HTTP answer (504). The upload
(status_viewset upload_cad) only stores the file, creates the job and queues
the celery task run_cad_import; the task runs progeo-cad_factory
(docker/cad_factory/cad_reader.py, see docker_helper.run_cad_factory), passes
each output line on while it runs, then stores the points it printed.

A plan PDF (status_viewset from_pdf) is a job of kind "lageplan": the
container renders it as PNG into UPLOAD_DIR/cad_imports, which is stored as a
new Lageplan of the location.

A Klemmliste PDF (status_viewset klemmliste) is a job of kind "klemmliste":
the container reads its sensor names (cad_reader.py --klemmliste); the result
is {"rows": [{sensor, mux, pin, position, page}], "warnings", "method"} -
nothing is stored until the user applies it (helper/klemmliste_names.py).

A job lives JOB_TTL_SECONDS in the cache (written by the task only):

    {"status": "queued" | "running" | "done" | "failed", "log": [line, ...],
     "result": upload_cad's answer (location_id, stored, points) once done -
               upload_png's (lageplan_answer) for a "lageplan" job,
     "error": why it failed, ...}

Every log line also goes to the channel layer group job_group(job_id) as
{"type": "cad.log", "seq": index in "log", "line": text}, the end as
{"type": "cad.done", "job": public_job(...)} - the websocket
/ws/cad_import/<job_id>/ (consumer.CadImportJobConsumer) forwards them;
measure_points/cad_job is the HTTP fallback.
"""
import json
import os
import posixpath
import re
from uuid import uuid4

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.conf import settings
from django.core.cache import cache
from django.utils import timezone

from progeo.helper.basics import dlog, elog

# Below UPLOAD_DIR: the uploaded plans and the PNGs rendered from PDFs.
IMPORT_DIR = "cad_imports"
# The band end of a dm sensor - x/y its start (ProgeoMeasurePoint, cad_reader.normalize_points).
END_FIELDS = ("x_end", "y_end", "nx_end", "ny_end")
JOB_TTL_SECONDS = 24 * 60 * 60
# The container's log is a few lines - this only guards the cache entry against a runaway one.
MAX_LOG_LINES = 2000
# progeo-cad_factory is killed after this; below celery's task_soft_time_limit (1 h).
CAD_FACTORY_TIMEOUT_SECONDS = int(os.getenv("CAD_FACTORY_TIMEOUT_SECONDS", "1800"))
# "[12:00:00 +1.2s 80 MB] " in front of every cad_reader.py log line.
_LOG_PREFIX_RE = re.compile(r"^\[[^\]]*\]\s*")

JOB_ID_RE = re.compile(r"^[0-9a-f]{32}$")
FINISHED = ("done", "failed")


def job_group(job_id: str) -> str:
    return f"cad-import.{job_id}"


def _key(job_id: str) -> str:
    return f"cad_import_job:{job_id}"


def create_job(*, user_id, location_pk, db_name, cad_input, source_name, coord_margin=0.2, kind="points",
               device_ranges=None, lageplan_id=None) -> str:
    """cad_input: the uploaded plan, relative to the project root (media/uploads/...);
    kind: "points" (DWG/DXF), "lageplan" (plan PDF) or "klemmliste"; device_ranges: the devices of
    the location the imported points are connected to, lageplan_id: the plan
    they go onto (store_measure_points)."""
    job_id = uuid4().hex
    _save(job_id, {
        "job_id": job_id,
        "kind": kind,
        "status": "queued",
        "user_id": user_id,
        "location_pk": location_pk,
        "db_name": db_name,
        "device_ranges": device_ranges,
        "lageplan_id": lageplan_id,
        "cad_input": cad_input,
        "source_name": source_name,
        "coord_margin": coord_margin,
        "created_at": timezone.now().isoformat(),
        "finished_at": None,
        "log": [],
        "result": None,
        "error": None,
    })
    return job_id


def get_job(job_id: str) -> dict | None:
    if not JOB_ID_RE.match(job_id or ""):
        return None
    return cache.get(_key(job_id))


def public_job(job: dict) -> dict:
    """What the job's user sees (no database or file names)."""
    keys = ("job_id", "kind", "status", "source_name", "created_at", "finished_at", "log", "result", "error")
    return {key: job.get(key) for key in keys}


def _save(job_id: str, job: dict) -> None:
    cache.set(_key(job_id), job, JOB_TTL_SECONDS)


def _send(job_id: str, event: dict) -> None:
    try:
        async_to_sync(get_channel_layer().group_send)(job_group(job_id), event)
    except Exception as exc:  # noqa: BLE001 - the job goes on, clients still poll the cache
        elog(f"CAD import {job_id}: could not send {event.get('type')}: {exc}", tag="[CAD-IMPORT]")


def _append_log(job: dict, line: str) -> None:
    log = job["log"]
    if len(log) > MAX_LOG_LINES:
        return
    if len(log) == MAX_LOG_LINES:
        line = f"... more than {MAX_LOG_LINES} lines - the rest is not shown"
    log.append(line)
    _save(job["job_id"], job)
    _send(job["job_id"], {"type": "cad.log", "seq": len(log) - 1, "line": line})


def device_of(device_ranges, sensor_order: int):
    """The device pk whose range [first, last] (last None: open) holds sensor_order, else None."""
    for device_pk, first, last in device_ranges or ():
        if first <= sensor_order and (last is None or sensor_order <= last):
            return device_pk
    return None


class LageplanGone(LookupError):
    """The Lageplan an import was meant for is not at the location (any more)."""


def main_lageplan(location, db_name: str):
    """The location's main Lageplan - the first of measure_points
    ?with_lageplan=1 (active, else newest). Points without a plan show on it."""
    from progeo.v1.models import ProgeoLageplan

    return ProgeoLageplan.objects.using(db_name).filter(location=location).order_by(*ProgeoLageplan.ORDER).first()


def points_on_plan(location, db_name: str, lageplan):
    """The measure points shown on `lageplan`: those tied to it - and, for the
    main plan (or no plan at all), those without a plan."""
    from django.db.models import Q

    from progeo.v1.models import ProgeoMeasurePoint

    points = ProgeoMeasurePoint.objects.using(db_name).filter(location=location)
    if lageplan is None:
        return points.filter(lageplan__isnull=True)
    main = main_lageplan(location, db_name)
    if main is not None and main.pk == lageplan.pk:
        return points.filter(Q(lageplan__isnull=True) | Q(lageplan=lageplan))
    return points.filter(lageplan=lageplan)


def import_lageplan(location, db_name: str, lageplan_id=None):
    """The Lageplan imported points go onto: `lageplan_id` (LageplanGone unless
    it is at the location), else the main plan - None while there is none."""
    from progeo.v1.models import ProgeoLageplan

    if lageplan_id in (None, ""):
        return main_lageplan(location, db_name)
    try:
        lageplan_id = int(lageplan_id)
    except (TypeError, ValueError):
        raise LageplanGone(f"Invalid lageplan_id: {lageplan_id!r}") from None
    lageplan = ProgeoLageplan.objects.using(db_name).filter(location=location, pk=lageplan_id).first()
    if lageplan is None:
        raise LageplanGone(f"Lageplan {lageplan_id} is not at this location")
    return lageplan


def _number_ranges(numbers) -> str:
    """1, 86, 87, 88 -> "1, 86-88"."""
    runs = []
    for number in sorted(set(numbers)):
        if runs and number == runs[-1][1] + 1:
            runs[-1][1] = number
        else:
            runs.append([number, number])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in runs)


def store_measure_points(location, db_name: str, points: list, device_ranges=None, lageplan_id=None) -> dict:
    """Replaces the measure points on one Lageplan with the imported ones (one
    bulk insert), tied to it: `lageplan_id`, else the main plan (import_lageplan
    - LageplanGone if it is not at the location). The points on the other
    plans stay. Returns upload_cad's answer {"location_id", "lageplan_id",
    "stored" (imported), "points" (all of the location), "warning"}.

    sensor_order is unique per location, not per plan - it addresses the
    sensor on its device (alarms, thresholds, device ranges). Numbers also used
    on another plan are stored anyway and named in "warning".

    device_ranges: [(device pk, first, last), ...] - the sensors (sensor_order)
    first..last (None: all from first on) are connected to that device, and
    its pair 1 is sensor `first` (ProgeoDevice.first_sensor_order). Without
    ranges each point gets the device whose inputs measure it
    (device_inputs.device_lookup - wizard step 2, the Klemmliste)."""
    from django.db import transaction

    from progeo.v1.models import ProgeoDevice, ProgeoMeasurePoint
    from progeo.v1.serializers import ProgeoMeasurePointSerializer

    lageplan = import_lageplan(location, db_name, lageplan_id)
    if device_ranges:
        device_for = lambda order: device_of(device_ranges, order)  # noqa: E731
    else:
        # Without ranges: the device whose inputs measure the sensor (wizard step 2).
        from progeo.helper.device_inputs import device_lookup

        device_for = device_lookup(db_name, location)
    bulk_points = []
    reference_sensor_order = None
    # bulk_create skips save(), which sets last_fetched.
    now = timezone.now()
    for idx, point in enumerate(points, start=1):
        # pos: the sensor's own number (a dm label's NNN, a text row's id), else its place.
        try:
            sensor_order = int(point["pos"])
        except (KeyError, TypeError, ValueError):
            sensor_order = idx
        if bool(point.get("reference")):
            reference_sensor_order = sensor_order
        bulk_points.append(ProgeoMeasurePoint(
            last_fetched=now,
            location=location,
            lageplan=lageplan,
            device_id=device_for(sensor_order),
            sensor_order=sensor_order,
            x=point.get("x"),
            y=point.get("y"),
            nx=point.get("nx"),
            ny=point.get("ny"),
            grid_x=point.get("gx", 0),
            grid_y=point.get("gy", 0),
            **{field: point.get(field) for field in END_FIELDS},
        ))

    replaced = points_on_plan(location, db_name, lageplan)
    with transaction.atomic(using=db_name):
        replaced.delete()
        ProgeoMeasurePoint.objects.using(db_name).bulk_create(bulk_points)
        for device_pk, first, _last in device_ranges or ():
            ProgeoDevice.objects.using(db_name).filter(pk=device_pk, location=location).update(
                first_sensor_order=first
            )

    # Sensor numbers the other plans of the location use as well.
    imported_orders = {point.sensor_order for point in bulk_points}
    elsewhere = (
        ProgeoMeasurePoint.objects.using(db_name)
        .filter(location=location, sensor_order__in=imported_orders)
        .exclude(pk__in=points_on_plan(location, db_name, lageplan).values("pk"))
        .values_list("sensor_order", flat=True)
    )
    clashes = set(elsewhere)
    warning = (
        f"Sensor number(s) {_number_ranges(clashes)} are on another Lageplan of this location as well - "
        "sensor numbers address the sensors on their devices, so they must differ between the plans."
        if clashes else None
    )

    if lageplan is not None:
        # Clip the heat at the building outlines (helper/auto_heat_limits.py).
        from progeo.helper.auto_heat_limits import schedule_auto_heat_limitations

        schedule_auto_heat_limitations(db_name, lageplan.pk)

    stored_qs = ProgeoMeasurePoint.objects.using(db_name).filter(location=location).order_by("sensor_order", "id")
    stored = ProgeoMeasurePointSerializer(
        stored_qs,
        many=True,
        context={"reference_sensor_order": reference_sensor_order},
    ).data
    return {
        "location_id": location.id,
        "lageplan_id": lageplan.pk if lageplan else None,
        "stored": len(bulk_points),
        "points": stored,
        "warning": warning,
    }


def _location_points(location, db_name: str) -> list:
    """All measure points of the location, as upload_cad answers them."""
    from progeo.v1.models import ProgeoMeasurePoint
    from progeo.v1.serializers import ProgeoMeasurePointSerializer

    points = ProgeoMeasurePoint.objects.using(db_name).filter(location=location).order_by("sensor_order", "id")
    return ProgeoMeasurePointSerializer(points, many=True, context={"reference_sensor_order": None}).data


def lageplan_answer(lageplan) -> dict:
    """upload_png's answer for a stored Lageplan - also the result of a "lageplan" job."""
    from progeo.helper.auto_repair import status as auto_repair_status
    from progeo.v1.serializers import ProgeoLageplanSerializer

    return {
        "message": "Lageplan uploaded successfully.",
        "files0": lageplan.lageplan.name,
        "lageplan_id": lageplan.pk,
        "lageplan_url": posixpath.join("media", "uploads", lageplan.lageplan.name),
        # The new plan as listed by measure_points ?with_lageplan=1.
        "lageplan": ProgeoLageplanSerializer(lageplan).data,
        # An mx-PEEL plan's Auto-Repair runs in the background (helper/auto_repair.py):
        # its state - measure_points/auto_order/status follows it.
        "auto_repair": (auto_repair_status(lageplan._state.db or "default", lageplan.pk) or {}).get("state"),
    }


def _finish(job: dict, status: str, *, result=None, error=None) -> None:
    if error:
        _append_log(job, f"ERROR: {error}")
    job.update(status=status, result=result, error=error, finished_at=timezone.now().isoformat())
    _save(job["job_id"], job)
    _send(job["job_id"], {"type": "cad.done", "job": public_job(job)})


def _is_points_output(line: str) -> bool:
    """The points (Klemmliste, dm sensors) JSON on stdout - big, it comes with the result instead."""
    text = line.strip()
    return text.startswith(("[{", '{"rows"', '{"dm_bands"', '{"mx_markers"')) or text == "[]"


def import_dm_sensors(job: dict, location, lageplan, dm: dict) -> dict:
    """The dm sensors a plan PDF's render read (cad_reader.read_pdf_dm_bands)
    placed on its new Lageplan - for a smartex dm location only
    (helper/dm_plan_import.py). Never raises: the Lageplan stands either way.
    Returns the result's "dm_import": {state: "applied" | "skipped" | "failed",
    message, moved, created, ...}."""
    from progeo.helper import dm_plan_import
    from progeo.helper.plan_meters import image_size

    bands = dm.get("dm_bands") or []
    notes = []
    if dm.get("without_band"):
        notes.append(f"{len(dm['without_band'])} label(s) without a band, not placed: "
                     f"{', '.join(dm['without_band'][:20])}")
    if dm.get("unlabelled_bands"):
        notes.append(f"{dm['unlabelled_bands']} orange band(s) without a dm label")
    if dm.get("outside"):
        notes.append(f"{len(dm['outside'])} label(s) outside the plan: {', '.join(dm['outside'][:20])}")
    if dm.get("joined"):
        notes.append(f"drawn in pieces, joined: {', '.join(dm['joined'][:20])}")
    outliers = dm.get("length_outliers") or []
    if outliers:
        notes.append("length unlike the neighbours - check: " + ", ".join(
            f"dm {row['pos']:03d}" for row in outliers[:20]))
    for note in notes:
        _append_log(job, f"dm sensors: {note}")
    if not dm_plan_import.wants_dm_import(location):
        _append_log(job, f"{len(bands)} dm sensor(s) read - not placed: the location is no smartex dm project")
        return {"state": "skipped", "message": "The location is no smartex dm project", "sensors": len(bands)}
    bands = [band for band in bands if band.get("ex") is not None]
    if not bands:
        return {"state": "skipped", "message": "No dm bands found on the plan", "sensors": 0}
    size = image_size(lageplan)
    if not size:
        return {"state": "failed", "message": "The rendered plan image could not be read", "sensors": len(bands)}
    try:
        placed = dm_plan_import.place_dm_bands(location, job["db_name"], lageplan, bands, size)
    except Exception as exc:  # noqa: BLE001 - the Lageplan stands, the wizard can place the points by hand
        elog(f"CAD import {job['job_id']}: placing the dm sensors failed", exc, tag="[CAD-IMPORT]")
        _append_log(job, f"dm sensors could not be placed: {type(exc).__name__}: {exc}")
        return {"state": "failed", "message": f"{type(exc).__name__}: {exc}", "sensors": len(bands)}
    message = (f"{placed['sensors']} dm sensor(s) placed on the plan: {placed['moved']} measure point(s) moved, "
               f"{placed['created']} created")
    if placed["duplicates"]:
        message += f"; read twice (the first counts): {_number_ranges(placed['duplicates'])}"
    _append_log(job, message)
    return {"state": "applied", "message": message, "notes": notes, **placed,
            # Most off first - the wizard names them for a check (E + drag fixes an end).
            "length_outliers": [row["pos"] for row in outliers]}


def import_mx_sensors(job: dict, location, lageplan, read: dict) -> dict:
    """The mx-va sensors and their fields a plan PDF's render read
    (cad_reader.read_pdf_mx_fields) placed on its new Lageplan - for a smartex
    mx-va location only (helper/mx_va_plan.py). Never raises: the Lageplan
    stands either way. Returns the result's "mx_import": {state: "applied" |
    "skipped" | "failed", message, notes, sensors, moved, created, fields,
    without_field}."""
    from progeo.helper import mx_va_plan
    from progeo.helper.plan_meters import image_size

    markers = read.get("mx_markers") or []
    notes = []
    if read.get("mx_unread"):
        notes.append(f"{len(read['mx_unread'])} sensor label(s) unreadable - those sensors are not placed")
    if read.get("mx_without_label"):
        notes.append(f"{len(read['mx_without_label'])} sensor box(es) without an \"mx\" label")
    if read.get("mx_duplicates"):
        notes.append("read twice (the first counts): "
                     + ", ".join(mx_va_plan.sensor_name(number) for number in read["mx_duplicates"][:20]))
    if read.get("mx_outside"):
        notes.append(f"{len(read['mx_outside'])} sensor(s) outside the plan: {', '.join(read['mx_outside'][:20])}")
    for note in notes:
        _append_log(job, f"mx-va sensors: {note}")
    if not mx_va_plan.wants_mx_import(location):
        _append_log(job, f"{len(markers)} mx-va sensor(s) read - not placed: the location is no smartex mx-va project")
        return {"state": "skipped", "message": "The location is no smartex mx-va project", "sensors": len(markers)}
    if not markers:
        return {"state": "skipped", "message": "No readable mx-va sensors found on the plan", "notes": notes,
                "sensors": 0}
    size = image_size(lageplan)
    if not size:
        return {"state": "failed", "message": "The rendered plan image could not be read", "sensors": len(markers)}
    try:
        placed = mx_va_plan.import_fields(location, job["db_name"], lageplan, read, size)
    except Exception as exc:  # noqa: BLE001 - the Lageplan stands, the wizard can place the points by hand
        elog(f"CAD import {job['job_id']}: placing the mx-va sensors failed", exc, tag="[CAD-IMPORT]")
        _append_log(job, f"mx-va sensors could not be placed: {type(exc).__name__}: {exc}")
        return {"state": "failed", "message": f"{type(exc).__name__}: {exc}", "sensors": len(markers)}
    message = (f"{placed['sensors']} mx-va sensor(s) placed on the plan: {len(placed['moved'])} measure point(s) "
               f"moved, {len(placed['created'])} created; {placed['fields']} field(s) stored")
    if placed["without_field"]:
        message += f"; without a closed field: {_number_ranges(placed['without_field'])}"
    _append_log(job, message)
    return {"state": "applied", "message": message, "notes": notes, **placed}


def extract_json_object(output: str):
    """The last JSON object in the container's stdout, None without one."""
    for line in reversed([line.strip() for line in (output or "").splitlines()]):
        if not line.startswith("{"):
            continue
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, dict):
            return parsed
    return None


def extract_json_list(output: str):
    """The last JSON list in the container's stdout, None without one."""
    for line in reversed([line.strip() for line in (output or "").splitlines()]):
        if not line.startswith("["):
            continue
        try:
            parsed = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(parsed, list):
            return parsed
    return None


def failure_reason(outcome: dict) -> str:
    """Why a container run gave no points, for the user."""
    if outcome.get("timed_out"):
        return f"Stopped after {CAD_FACTORY_TIMEOUT_SECONDS // 60} minutes (CAD_FACTORY_TIMEOUT_SECONDS)."
    exit_code = outcome.get("exit_code")
    if outcome.get("oom_killed") or exit_code == 137:
        return ("progeo-cad_factory ran out of memory and was killed (exit code 137) - "
                "the CAD file is too big for the memory available to the container.")
    stderr_lines = [line for line in (outcome.get("stderr") or "").splitlines() if line.strip()]
    last = _LOG_PREFIX_RE.sub("", stderr_lines[-1]) if stderr_lines else "no error output"
    if exit_code == 2:  # cad_reader.py: not readable or no measure points - its message is for the user
        return last
    if exit_code == 0:
        return f"progeo-cad_factory gave no result: {last}"
    return f"progeo-cad_factory failed (exit code {exit_code}): {last}"


def run_job(job_id: str) -> None:
    """Runs progeo-cad_factory for a queued job and stores the points - or,
    for a "lageplan" job, the rendered Lageplan (celery task run_cad_import)."""
    from progeo.helper.docker_helper import run_cad_factory
    from progeo.v1.creator import save_lageplan_upload
    from progeo.v1.models import ProgeoLocation

    job = get_job(job_id)
    if not job or job["status"] != "queued":
        return
    job["status"] = "running"
    _append_log(job, f"Starting progeo-cad_factory for {job['source_name']}")
    is_lageplan = job.get("kind") == "lageplan"
    is_klemmliste = job.get("kind") == "klemmliste"
    png_name = f"{job_id}.png" if is_lageplan else None
    png_path = os.path.join(settings.UPLOAD_DIR, IMPORT_DIR, png_name) if png_name else None

    def on_line(line: str) -> None:
        if line.strip() and not _is_points_output(line):
            dlog(f"{job_id}: {line}", tag="[CAD-FACTORY]")
            _append_log(job, line)

    try:
        outcome = run_cad_factory(
            cad_input=job["cad_input"],
            coord_margin=job["coord_margin"],
            timeout_seconds=CAD_FACTORY_TIMEOUT_SECONDS,
            on_line=on_line,
            run_id=job_id[:12],
            png_out=png_name,
            **({"mode": "klemmliste"} if is_klemmliste else {}),
        )
        if is_klemmliste:
            parsed = extract_json_object(outcome["stdout"])
            if outcome["exit_code"] != 0 or not parsed or not parsed.get("rows"):
                _finish(job, "failed", error=failure_reason(outcome))
                return
            result = {"rows": parsed["rows"], "warnings": parsed.get("warnings") or [],
                      "method": parsed.get("method"), "units": parsed.get("units") or []}
            _append_log(job, f"Read {len(result['rows'])} sensor names")
            _finish(job, "done", result=result)
            return
        points = None if is_lageplan else extract_json_list(outcome["stdout"])
        produced = os.path.isfile(png_path) if is_lageplan else points is not None
        if outcome["exit_code"] != 0 or not produced:
            _finish(job, "failed", error=failure_reason(outcome))
            return

        location = ProgeoLocation.objects.using(job["db_name"]).filter(pk=job["location_pk"]).first()
        if location is None:
            _finish(job, "failed", error="The location no longer exists.")
            return
        if is_lageplan:
            with open(png_path, "rb") as handle:
                png_bytes = handle.read()
            name = f"{os.path.splitext(job['source_name'])[0]}.png"
            lageplan = save_lageplan_upload(location, png_bytes, name, db=job["db_name"])
            _append_log(job, f"Stored Lageplan #{lageplan.pk}")
            result = lageplan_answer(lageplan)
            # A dm plan: its sensors ("dm NNN" + band) become the measure points;
            # an mx-va plan: its sensors ("mx NN" boxes) and their fields.
            sensors = extract_json_object(outcome["stdout"]) or {}
            if "dm_bands" in sensors:
                result["dm_import"] = import_dm_sensors(job, location, lageplan, sensors)
            if "mx_markers" in sensors:
                result["mx_import"] = import_mx_sensors(job, location, lageplan, sensors)
                if result["mx_import"]["state"] == "applied":
                    # The plan as stored now - with its fields.
                    result["lageplan"] = lageplan_answer(lageplan)["lageplan"]
            if any(result.get(key, {}).get("state") == "applied" for key in ("dm_import", "mx_import")):
                result["points"] = _location_points(location, job["db_name"])
            _finish(job, "done", result=result)
            return
        try:
            result = store_measure_points(
                location, job["db_name"], points, job.get("device_ranges"), lageplan_id=job.get("lageplan_id")
            )
        except LageplanGone as exc:
            _finish(job, "failed", error=f"{exc} - it was removed during the import.")
            return
        plan = f" on Lageplan #{result['lageplan_id']}" if result["lageplan_id"] else ""
        _append_log(job, f"Stored {result['stored']} measure points{plan}")
        if result["warning"]:
            _append_log(job, f"Warning: {result['warning']}")
        _finish(job, "done", result=result)
    except Exception as exc:  # noqa: BLE001 - reported to the user
        elog(f"CAD import {job_id} failed", exc, tag="[CAD-FACTORY]")
        _finish(job, "failed", error=f"{type(exc).__name__}: {exc}")
    finally:
        if png_path and os.path.isfile(png_path):
            os.remove(png_path)
