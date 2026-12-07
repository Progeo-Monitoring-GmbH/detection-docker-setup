"""What a node server and its root server share (docs/specs/node_sync.md):
the locations of the node's account with their Lageplans, devices and measure
points - read into one comparable form (payload + hash) and written back from
it. The same code on both sides: the root answers with it (helper/node_root.py),
the node compares and hands over with it (helper/node_link.py).

An object is known to both sides by a `uid` (ProgeoSyncObject) - a random id,
a device's raw_hash. Payloads name other objects by uid, never by pk: the ids
differ between the servers and repeat across the project databases.

Not shared: users and access rules, alarms (each side evaluates its
measurements), notifications, noise profiles, sensor mappings, commands - and
what only one side decides (notifications_disabled, the readiness score, the
merge state: a location merged into another is left out)."""

import hashlib
import json
import math
import os
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import DEFAULT_DB_ALIAS

from progeo.v1.models import (
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurePoint,
    ProgeoSyncObject,
)

PROTOCOL_VERSION = 1

# Parents first: objects are written in this order and deleted in reverse.
KINDS = ("location", "lageplan", "device", "point")

LOCATION_FIELDS = (
    "name", "plz", "address", "city", "manager", "telefon", "mail", "country", "contact_person",
    "project_id", "project_type", "customer_project_nr", "latitude", "longitude",
    "alarm_threshold", "alarm_priority", "alarm_integration_depth", "alarm_umfeld", "alarm_distance",
    "alarm_timeout", "alarm_m_status", "pe_geschaltet", "rain_check_enabled", "language",
)
LAGEPLAN_FIELDS = (
    "name", "offset_x", "offset_y", "scale_x", "scale_y", "flip_x", "flip_y", "offset_latitude",
    "offset_longitude", "reference_x", "reference_y", "meters_per_pixel", "heat_limitations", "heat_sigma",
    "heat_exponent", "is_active", "position",
)
DEVICE_FIELDS = (
    "type", "hardware", "version", "chip_id", "mac", "project_id", "device_ip", "has_internet", "data_interval",
    "pull_resistance", "firmware_bundle", "first_sensor_order", "sensor_count",
)
# Not last_value: it changes with every measurement.
POINT_FIELDS = (
    "name", "sensor_order", "x", "y", "nx", "ny", "grid_x", "grid_y", "x_end", "y_end", "nx_end", "ny_end",
    "threshold", "disabled",
)
POINT_REQUIRED = ("sensor_order", "x", "y", "nx", "ny", "grid_x", "grid_y")

# Lageplan files a node may hand in (the root's own uploads: images and PDFs).
PLAN_FILE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff", ".svg", ".pdf")
PLAN_FILE_MAX_BYTES = 50 * 1024 * 1024

DB = DEFAULT_DB_ALIAS


class ApplyError(Exception):
    """Why an object was not taken over. `code` is for the other side."""

    def __init__(self, reason, code="invalid"):
        super().__init__(reason)
        self.code = code


# ---------------------------------------------------------------------------- applying

_local = threading.local()


@contextmanager
def applying():
    """While rows are written from the other side's state: the node's change
    signals (helper/node_signals.py) stay quiet - nothing to hand back."""
    depth = getattr(_local, "depth", 0)
    _local.depth = depth + 1
    try:
        yield
    finally:
        _local.depth = depth


def is_applying() -> bool:
    return getattr(_local, "depth", 0) > 0


# ---------------------------------------------------------------------------- payloads

def payload_hash(payload) -> str:
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str).encode()
    ).hexdigest()


def same_fields(theirs, ours) -> bool:
    """Does `theirs` say what `ours` (a payload built here) says? Compared on
    our fields - a newer sender's extra fields don't count - and without the
    Lageplan file, which travels on its own."""
    if not isinstance(theirs, dict):
        return False
    return all(theirs.get(name) == value for name, value in ours.items() if name != "file")


def revision_of(entries) -> str:
    """One hash over every object's hash: equal revisions, nothing to fetch."""
    lines = sorted(f"{entry.kind}:{entry.uid}:{entry.hash}" for entry in entries)
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def _plain(value):
    """A model value as JSON carries it (no NaN / infinity)."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    return value


def _values(obj, names):
    """The fields as the database returns them - also of an object not read
    back yet (a float column still holding the int it was given): the hash
    must not depend on that."""
    values = {}
    for name in names:
        value = getattr(obj, name)
        if value is not None:
            try:
                value = obj._meta.get_field(name).to_python(value)
            except (ValidationError, TypeError, ValueError):
                pass
        values[name] = _plain(value)
    return values


def _set_fields(obj, names, data) -> set:
    """Set the `names` present in `data` on `obj`; returns the changed ones.
    Values are brought into the field's type; what the column cannot hold
    (null, too long) raises ApplyError."""
    changed = set()
    for name in names:
        if name not in data:
            continue
        field = obj._meta.get_field(name)
        try:
            value = field.to_python(data[name])
        except (ValidationError, TypeError, ValueError):
            raise ApplyError(f"{name}: invalid value") from None
        if value is None and not field.null:
            raise ApplyError(f"{name}: must not be empty")
        if isinstance(value, str) and field.max_length and len(value) > field.max_length:
            raise ApplyError(f"{name}: longer than {field.max_length} characters")
        if isinstance(value, float) and not math.isfinite(value):
            raise ApplyError(f"{name}: invalid value")
        if getattr(obj, name) != value:
            setattr(obj, name, value)
            changed.add(name)
    return changed


def plan_file_path(plan):
    """The plan's file below UPLOAD_DIR, or None."""
    from progeo.helper.auto_heat_limits import plan_image_path

    return plan_image_path(plan)


def _file_sha256(path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def store_plan_file(plan, db, content, ext) -> None:
    """Make `content` (bytes or a Django file) the file of `plan`. The former
    file stays on disk (another plan may still use it)."""
    from django.core.files.base import ContentFile
    from django.core.files.storage import FileSystemStorage

    from progeo.helper.basics import save_check_dir

    ext = (ext or "").lower()
    if ext not in PLAN_FILE_EXTENSIONS:
        raise ApplyError(f"file type {ext or '?'} is not accepted", code="file_type")
    save_check_dir(settings.UPLOAD_DIR, "lageplan")
    location = ProgeoLocation.objects.using(DB).filter(pk=plan.location_id).only("pk", "project_id").first()
    project = getattr(location, "project_id", None) or ""
    filename = f"lageplan/{plan.location_id}_{project}_{int(time.time())}{ext}"
    if isinstance(content, (bytes, bytearray)):
        content = ContentFile(bytes(content))
    plan.lageplan = FileSystemStorage(location=settings.UPLOAD_DIR).save(filename, content)
    with applying():
        plan.save(using=db, update_fields=["lageplan"])


# ---------------------------------------------------------------------------- the shared objects

@dataclass
class Entry:
    """A shared object as it is here."""
    kind: str
    uid: str
    obj: object
    db: str
    row: ProgeoSyncObject
    payload: dict
    hash: str


class SyncSpace:
    """The shared objects of `account` on this server. `node`: the node the
    uids belong to (root side), None on the node itself. `authority`: this is
    the root - it decides the project numbers and which devices a node may
    claim, and no push clears a Lageplan file."""

    def __init__(self, account, node=None, authority=False):
        self.account = account
        self.node = node
        self.authority = authority
        self.entries = {}  # (kind, uid) -> Entry
        self.rows = {}  # (kind, uid) -> ProgeoSyncObject, also detached ones and those without object
        self._plan_uid = {}  # (db, pk) -> uid
        self._device_uid = {}  # (db, pk) -> uid (raw_hash)
        self._location_uid = {}  # pk -> uid
        self._touched = {}  # id(row) -> row whose meta changed while reading

    # ------------------------------------------------------------------ reading

    def collect(self):
        """Read every shared object of the account, giving new ones a uid."""
        from progeo.helper.project_dbs import locations_by_db

        rows = list(ProgeoSyncObject.objects.using(DB).filter(node=self.node))
        self.rows = {(row.kind, row.uid): row for row in rows}
        by_object = {(row.kind, row.location_id, row.object_id): row for row in rows}
        self.entries, self._plan_uid, self._device_uid, self._location_uid = {}, {}, {}, {}
        fresh = []

        def row_for(kind, location_id, object_id, uid=None):
            row = self.rows.get((kind, uid)) if uid else by_object.get((kind, location_id, object_id))
            if row is None:
                row = ProgeoSyncObject(
                    node=self.node, kind=kind, uid=uid or uuid.uuid4().hex, location_id=location_id,
                    object_id=object_id, meta={},
                )
                fresh.append(row)
                self.rows[(kind, row.uid)] = row
            elif (row.location_id, row.object_id) != (location_id, object_id):
                # A device (found by its hash) that moved to another location.
                row.location_id, row.object_id = location_id, object_id
                self._touched[id(row)] = row
            return row

        shared = []
        locations = ProgeoLocation.objects.using(DB).filter(account=self.account, merged_at__isnull=True)
        for location in locations.order_by("pk"):
            row = row_for("location", location.pk, location.pk)
            if row.meta.get("detached"):
                continue
            shared.append(location)
            self._location_uid[location.pk] = row.uid
            self._add("location", row, location, DB)

        for db, group in locations_by_db(shared, self.account).items():
            ids = [location.pk for location in group]
            plans = list(ProgeoLageplan.objects.using(db).filter(location_id__in=ids).order_by("pk"))
            devices = list(ProgeoDevice.objects.using(db).filter(location_id__in=ids).order_by("pk"))
            points = list(ProgeoMeasurePoint.objects.using(db).filter(location_id__in=ids).order_by("pk"))
            for kind, objects in (("lageplan", plans), ("device", devices), ("point", points)):
                for obj in objects:
                    row = row_for(kind, obj.location_id, obj.pk, uid=obj.raw_hash if kind == "device" else None)
                    if not row.meta.get("detached"):
                        self._add(kind, row, obj, db)

        if fresh:
            ProgeoSyncObject.objects.using(DB).bulk_create(fresh)
        self.flush_rows()
        return self

    def missing_rows(self):
        """The rows whose object is gone here (deleted, or its location is no
        longer shared) - not the detached ones."""
        return [row for key, row in self.rows.items() if key not in self.entries and not row.meta.get("detached")]

    def drop_missing_rows(self):
        gone = [row for row in self.missing_rows() if row.pk]
        if gone:
            ProgeoSyncObject.objects.using(DB).filter(pk__in=[row.pk for row in gone]).delete()
        for row in gone:
            self.rows.pop((row.kind, row.uid), None)

    def touch(self, row):
        """`row` changed (hashes, meta) - written by flush_rows."""
        self._touched[id(row)] = row

    def flush_rows(self):
        rows = [row for row in self._touched.values() if row.pk]
        self._touched = {}
        if rows:
            ProgeoSyncObject.objects.using(DB).bulk_update(
                rows, ["location_id", "object_id", "local_hash", "remote_hash", "meta"], batch_size=500
            )

    def _add(self, kind, row, obj, db) -> Entry:
        if kind == "lageplan":
            self._plan_uid[(db, obj.pk)] = row.uid
        elif kind == "device":
            self._device_uid[(db, obj.pk)] = row.uid
        payload = getattr(self, f"_{kind}_payload")(obj, row, db)
        entry = Entry(kind, row.uid, obj, db, row, payload, payload_hash(payload))
        self.entries[(kind, row.uid)] = entry
        return entry

    def _location_payload(self, location, row, db):
        return _values(location, LOCATION_FIELDS)

    def _lageplan_payload(self, plan, row, db):
        return {
            **_values(plan, LAGEPLAN_FIELDS),
            "location": self._location_uid.get(plan.location_id),
            "file": self._file_info(plan, row),
        }

    def _device_payload(self, device, row, db):
        return {**_values(device, DEVICE_FIELDS), "location": self._location_uid.get(device.location_id)}

    def _point_payload(self, point, row, db):
        return {
            **_values(point, POINT_FIELDS),
            "location": self._location_uid.get(point.location_id),
            "lageplan": self._plan_uid.get((db, point.lageplan_id)),
            "device": self._device_uid.get((db, point.device_id)),
        }

    def _file_info(self, plan, row):
        """{"sha256", "size", "ext"} of the plan's file, None without one. The
        hash is kept with the row and only read again when the file changed."""
        path = plan_file_path(plan)
        if not path:
            return None
        try:
            stat = os.stat(path)
        except OSError:
            return None
        name = plan.lageplan.name
        cached = row.meta.get("file") or {}
        if (cached.get("name"), cached.get("size"), cached.get("mtime")) == (name, stat.st_size, stat.st_mtime_ns):
            sha256 = cached.get("sha256")
        else:
            sha256 = _file_sha256(path)
            row.meta = {**row.meta, "file": {
                "name": name, "size": stat.st_size, "mtime": stat.st_mtime_ns, "sha256": sha256,
            }}
            self.touch(row)
        return {"sha256": sha256, "size": stat.st_size, "ext": os.path.splitext(name)[1].lower()}

    # ------------------------------------------------------------------ writing

    def apply(self, kind, uid, data) -> Entry:
        """Create or update the object `uid` from the other side's payload."""
        if kind not in KINDS:
            raise ApplyError(f"unknown kind {kind!r}")
        if not isinstance(uid, str) or not uid or len(uid) > ProgeoSyncObject._meta.get_field("uid").max_length:
            raise ApplyError("invalid uid")
        if not isinstance(data, dict):
            raise ApplyError("data must be an object")
        with applying():
            obj, db = getattr(self, f"_apply_{kind}")(uid, data, self.entries.get((kind, uid)))
        row = self.rows.get((kind, uid))
        if row is None:
            row = ProgeoSyncObject.objects.using(DB).create(
                node=self.node, kind=kind, uid=uid, location_id=self._location_of(kind, obj), object_id=obj.pk,
            )
            self.rows[(kind, uid)] = row
        elif (row.location_id, row.object_id) != (self._location_of(kind, obj), obj.pk) or row.meta.get("detached"):
            row.location_id, row.object_id = self._location_of(kind, obj), obj.pk
            row.meta = {key: value for key, value in row.meta.items() if key != "detached"}
            self.touch(row)
        if kind == "location":
            self._location_uid[obj.pk] = uid
        return self._add(kind, row, obj, db)

    @staticmethod
    def _location_of(kind, obj):
        return obj.pk if kind == "location" else obj.location_id

    def refresh(self, kind, uid) -> Entry:
        """Read the object's payload again (its file changed)."""
        entry = self.entries[(kind, uid)]
        return self._add(kind, entry.row, entry.obj, entry.db)

    def delete(self, kind, uid):
        """Delete the object here, with its row."""
        entry = self.entries.pop((kind, uid), None)
        row = self.rows.pop((kind, uid), None)
        if entry is not None:
            if kind == "lageplan":
                # Its measure points go with it (ProgeoMeasurePoint.lageplan cascades).
                for key, other in list(self.entries.items()):
                    if other.kind == "point" and other.db == entry.db and other.obj.lageplan_id == entry.obj.pk:
                        del self.entries[key]
            with applying():
                entry.obj.delete(using=entry.db)
        if row is not None and row.pk:
            self._touched.pop(id(row), None)
            row.delete(using=DB)

    def detach(self, kind, uid):
        """The root dropped a location or device: it stays here, but is no
        longer shared - with everything of a location."""
        entry = self.entries.pop((kind, uid), None)
        keys = [(kind, uid)]
        if kind == "location" and entry is not None:
            keys += [key for key, other in self.rows.items() if other.location_id == entry.obj.pk and key != (kind, uid)]
        for key in keys:
            self.entries.pop(key, None)
            row = self.rows.get(key)
            if row is not None:
                row.meta = {**row.meta, "detached": True}
                self.touch(row)

    def _location_entry(self, uid) -> Entry:
        entry = self.entries.get(("location", uid)) if uid else None
        if entry is None:
            raise ApplyError("its location is not shared", code="missing_parent")
        return entry

    def _apply_location(self, uid, data, entry):
        from progeo.helper import device_thresholds

        location = entry.obj if entry else ProgeoLocation(account=self.account)
        threshold_before = location.alarm_threshold
        # The root hands out the project numbers: a node asks for one with a
        # new location and never changes it afterwards.
        names = [name for name in LOCATION_FIELDS if not (self.authority and name == "project_id")]
        changed = _set_fields(location, names, data)
        if self.authority and entry is None:
            wanted = ProgeoLocation(project_id=None)
            _set_fields(wanted, ["project_id"], data)
            location.project_id = self._project_number(wanted.project_id)
        if entry is None or changed:
            location.save(using=DB)
        if entry is not None and location.alarm_threshold != threshold_before:
            # The controllers that check thresholds themselves get the new one.
            device_thresholds.sync_location_on_commit(location, DB)
        return location, DB

    def _project_number(self, wanted):
        """The number of a node's new location: the one it asks for unless a
        location of another account uses it, else the next free one."""
        from progeo.helper.location_merge import next_free_project_id

        if wanted is not None and wanted > 0:
            taken = ProgeoLocation.objects.using(DB).filter(project_id=wanted).exclude(account=self.account)
            if not taken.exists():
                return wanted
        return next_free_project_id()

    def _project_db(self, location, entry):
        from progeo.helper.project_dbs import location_db

        db = location_db(location, self.account)
        if entry is not None and entry.db != db:
            raise ApplyError("it lies in another project database - move it on the root server", code="other_project")
        return db

    def _apply_lageplan(self, uid, data, entry):
        location = self._location_entry(data.get("location")).obj
        db = self._project_db(location, entry)
        plan = entry.obj if entry else ProgeoLageplan(location_id=location.pk)
        changed = _set_fields(plan, LAGEPLAN_FIELDS, data)
        if not isinstance(plan.heat_limitations, list):
            raise ApplyError("heat_limitations: must be a list")
        if plan.location_id != location.pk:
            plan.location_id = location.pk
            changed.add("location")
        if not self.authority and "file" in data and data["file"] is None and plan.lageplan:
            # The root has no file for it (any more). A push never clears the root's.
            plan.lageplan = ""
            changed.add("lageplan")
        if entry is None or changed:
            plan.save(using=db)
        return plan, db

    def _apply_device(self, uid, data, entry):
        location = self._location_entry(data.get("location")).obj
        db = self._project_db(location, entry)
        device = entry.obj if entry else None
        if device is None:
            found_db, device = self._find_device(uid, db)
            if device is not None:
                if self.authority and not self._owns(device):
                    raise ApplyError(
                        "the root server knows this device outside of the node's account - assign it there",
                        code="device_taken",
                    )
                if found_db != db:
                    raise ApplyError(
                        "the device lies in another project database - move it on the root server", code="other_project"
                    )
        created = device is None
        if created:
            device = ProgeoDevice(raw_hash=uid)
        changed = _set_fields(device, DEVICE_FIELDS, data)
        if device.location_id != location.pk:
            device.location_id = location.pk
            changed.add("location")
        if created or changed:
            device.save(using=db)
        return device, db

    def _owns(self, device) -> bool:
        return bool(device.location_id) and ProgeoLocation.objects.using(DB).filter(
            pk=device.location_id, account=self.account
        ).exists()

    @staticmethod
    def _find_device(raw_hash, db):
        """(database, device) of a device with `raw_hash` anywhere here."""
        from progeo.helper.project_dbs import locate_device, split_enabled

        candidates = [db] if db == DB else [db, DB]
        for alias in candidates:
            device = ProgeoDevice.objects.using(alias).filter(raw_hash=raw_hash).first()
            if device is not None:
                return alias, device
        if split_enabled():
            alias = locate_device(raw_hash)
            if alias and alias not in candidates:
                return alias, ProgeoDevice.objects.using(alias).filter(raw_hash=raw_hash).first()
        return None, None

    def _apply_point(self, uid, data, entry):
        location = self._location_entry(data.get("location")).obj
        db = self._project_db(location, entry)
        point = entry.obj if entry else ProgeoMeasurePoint(location_id=location.pk)
        changed = _set_fields(point, POINT_FIELDS, data)
        if point.location_id != location.pk:
            point.location_id = location.pk
            changed.add("location")
        if "lageplan" in data:
            plan = self.entries.get(("lageplan", data["lageplan"])) if data["lageplan"] else None
            if data["lageplan"] and (plan is None or plan.db != db):
                raise ApplyError("its Lageplan is not shared", code="missing_parent")
            plan_id = plan.obj.pk if plan else None
            if point.lageplan_id != plan_id:
                point.lageplan_id = plan_id
                changed.add("lageplan")
        if "device" in data:
            # A device the other side does not share (or of another project) is left out.
            device = self.entries.get(("device", data["device"])) if data["device"] else None
            device_id = device.obj.pk if device is not None and device.db == db else None
            if point.device_id != device_id:
                point.device_id = device_id
                changed.add("device")
        for name in POINT_REQUIRED:
            if getattr(point, name) is None:
                raise ApplyError(f"{name}: must not be empty")
        if entry is None or changed:
            point.save(using=db)
        return point, db
