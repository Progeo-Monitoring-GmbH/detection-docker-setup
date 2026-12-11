"""The Dragino NB-IoT sensors for staff (helper/dragino_registry.py,
helper/dragino_ingest.py):

    GET    /v1/dragino/sensors/              registered sensors with what they sent last, their warnings
                                             (battery_low, silent) and the alarm limits
    POST   /v1/dragino/sensors/              register / assign one ({imei, location_id, label, sensor_type,
                                             divider_ohm, divider_real_ohm, supply_v, firmware, iccid,
                                             measure_point, wet_threshold_ma}) - then moves what it sent before
    POST   /v1/dragino/sensors/remove/       {imei}: drop it from the registry (measurements stay)
    POST   /v1/dragino/replace/              {old_imei, new_imei, since, iccid?, firmware?, and if neither is
                                             registered: location_id, label?, measure_point?, divider_ohm?, ..}
    POST   /v1/dragino/sensor-list/          multipart {file (.xlsx/.csv production list), location_id,
                                             sensor_type?, apply?}: preview per row; with apply=1 the new
                                             and changed rows are registered (helper/dragino_onboarding.py)
    GET    /v1/dragino/unassigned/           Dragino devices whose IMEI is not registered
    GET    /v1/dragino/import/               state of the log import (last run, its report)

Reading needs module_devices_enabled, writing module_devices_edit as well.
"""
from rest_framework import viewsets
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import staff_permissions_denied
from progeo.helper import dragino_registry as registry
from progeo.helper.basics import RequestFailed, RequestSuccess, elog, ilog

READ = ("module_devices_enabled",)
WRITE = ("module_devices_enabled", "module_devices_edit")


class DraginoViewSet(viewsets.ViewSet):
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    @action(detail=False, methods=["GET", "POST"], url_path="sensors")
    def sensors(self, request):
        if request.method == "POST":
            return self._register(request)
        if denied := staff_permissions_denied(request.user, *READ):
            return denied
        from django.conf import settings

        from progeo.helper import dragino_alarms as alarms

        entries = list(registry.load().values())
        status, locations = alarms.sensor_status(entries)
        rows = []
        for entry in entries:
            location = locations.get(entry["location_id"])
            active = registry.valid_at(entry, None)
            point = status.get(entry["device"], {})
            rows.append({
                **entry,
                "location_name": location.name if location else None,
                "project_id": location.project_id if location else None,
                "active": active,
                **point,
                # The measuring point's, so only on the sensor there now.
                "warnings": alarms.warnings_of(point) if active else [],
            })
        rows.sort(key=lambda row: (row.get("project_id") or 0, row.get("label") or "", row["imei"]))
        return RequestSuccess({"sensors": rows, "sensor_types": registry.SENSOR_TYPES, "limits": {
            "wet_threshold_ma": settings.DRAGINO_WET_THRESHOLD_MA,
            "battery_low_v": settings.DRAGINO_BATTERY_LOW_V,
            "silent_hint_hours": settings.DRAGINO_SILENT_HINT_HOURS,
            "silent_alarm_hours": settings.DRAGINO_SILENT_ALARM_HOURS,
        }})

    def _register(self, request):
        from progeo.helper import dragino_ingest as ingest

        if denied := staff_permissions_denied(request.user, *WRITE):
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        fields = ("imei", "iccid", "label", "sensor_type", "location_id", "measure_point", "divider_ohm",
                  "divider_real_ohm", "supply_v", "firmware", "wet_threshold_ma")
        try:
            entry = registry.register({field: data.get(field) for field in fields if field in data})
            _database, _device, changes = ingest.sync_device(entry, apply=True)
        except registry.RegistryError as exc:
            return RequestFailed({"reason": str(exc)})
        try:
            moved = ingest.reprocess([entry["imei"]], apply=True)
        except Exception as exc:  # noqa: BLE001 - registered; moving the old data can be repeated
            elog(f"dragino reprocess of {entry['imei']} failed: {exc!r}", tag="[DRAGINO]")
            moved = {"error": repr(exc)}
        ilog(f"dragino sensor {entry['imei']} registered by {request.user}: {entry}", tag="[DRAGINO]")
        return RequestSuccess({"sensor": entry, "device_changes": changes, "reprocess": moved})

    @action(detail=False, methods=["POST"], url_path="sensors/remove")
    def remove(self, request):
        if denied := staff_permissions_denied(request.user, *WRITE):
            return denied
        imei = str((request.data or {}).get("imei") or "")
        if not registry.remove(imei):
            return RequestFailed({"reason": f"{imei} is not registered"})
        ilog(f"dragino sensor {imei} removed from the registry by {request.user}", tag="[DRAGINO]")
        return RequestSuccess({"removed": imei})

    @action(detail=False, methods=["POST"], url_path="replace")
    def replace(self, request):
        from progeo.helper import dragino_ingest as ingest

        if denied := staff_permissions_denied(request.user, *WRITE):
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        # The new sensor's fields: needed when neither IMEI is registered yet.
        fields = {field: data.get(field) for field in ("iccid", "firmware", "label", "sensor_type", "location_id",
                                                       "measure_point", "divider_ohm", "divider_real_ohm")}
        try:
            old, new = registry.replace(str(data.get("old_imei") or ""), str(data.get("new_imei") or ""),
                                        data.get("since"), **fields)
            ingest.sync_device(new, apply=True)
            moved = ingest.reprocess([old["imei"], new["imei"]], apply=True)
        except registry.RegistryError as exc:
            return RequestFailed({"reason": str(exc)})
        ilog(f"dragino sensor {old['imei']} replaced by {new['imei']} from {new['valid_from']} "
             f"({request.user})", tag="[DRAGINO]")
        return RequestSuccess({"old": old, "new": new, "reprocess": moved})

    @action(detail=False, methods=["POST"], url_path="sensor-list")
    def sensor_list(self, request):
        """The production list: what registering it does, and with apply=1
        doing it. The file is read in memory only - never stored or logged
        (it has the device passwords)."""
        from progeo.helper import dragino_onboarding as onboarding
        from progeo.helper.table_file import MAX_FILE_BYTES

        if denied := staff_permissions_denied(request.user, *WRITE):
            return denied
        upload = request.FILES.get("file")
        if upload is None:
            return RequestFailed({"reason": "no file"})
        data = upload.read(MAX_FILE_BYTES + 1)
        apply = str(request.data.get("apply") or "").lower() in ("1", "true", "yes")
        try:
            result = onboarding.preview(data, upload.name, request.data.get("location_id"),
                                        request.data.get("sensor_type") or registry.IO_POINT)
        except registry.RegistryError as exc:
            return RequestFailed({"reason": str(exc)})
        answer = onboarding.public(result)
        if apply:
            answer["applied"] = onboarding.apply(result)
            ilog(f"dragino production list {upload.name!r} for location {result['location']['id']} by "
                 f"{request.user}: registered {answer['applied']['registered']}", tag="[DRAGINO]")
        return RequestSuccess(answer)

    @action(detail=False, methods=["GET"], url_path="unassigned")
    def unassigned(self, request):
        from progeo.helper import dragino_ingest as ingest

        if denied := staff_permissions_denied(request.user, *READ):
            return denied
        return RequestSuccess({"sensors": ingest.unassigned_sensors()})

    @action(detail=False, methods=["GET"], url_path="import")
    def import_state(self, request):
        from django.conf import settings

        from progeo.helper import dragino_log

        if denied := staff_permissions_denied(request.user, *READ):
            return denied
        return RequestSuccess({"enabled": settings.DRAGINO_IMPORT_ENABLED, **dragino_log.load_state()})
