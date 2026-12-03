"""Ankopplung runs of a location's geologger sections (ProgeoCouplingRun) -
the portal's "Ankopplung" tab. Mixed into LocationViewSet:

- GET location/<pk>/coupling-runs/?limit=   the newest runs (default 200, at most 1000),
                                            with the sections and their electrodes

Anyone who may open the location reads them, like its measurements.
"""

from rest_framework.decorators import action

from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.project_dbs import location_db
from progeo.v1.models import ProgeoCouplingRun, ProgeoDevice, ProgeoMeasurePoint

COUPLING_DEFAULT_LIMIT = 200
COUPLING_MAX_LIMIT = 1000
# What a run shows of its Stempel info (the run's configuration).
STEMPEL_KEYS = ("signalu", "signali", "messspannung", "referenzpunkt")


def _run_row(run):
    raw = run.raw_data or {}
    stempel = raw.get("stempel") or {}
    return {
        "id": run.pk,
        "device": run.device_id,
        "measured": run.measured.isoformat(),
        "eigenpotenzial": run.eigenpotenzial,
        "wirkpotenzial": run.wirkpotenzial,
        "differenz": raw.get("differenz") or [],
        "missing": raw.get("missing") or [],
        "stempel": {key: stempel[key] for key in STEMPEL_KEYS if key in stempel},
    }


class CouplingRunsMixin:
    """Needs the LocationViewSet's _find_location."""

    @action(detail=True, url_path="coupling-runs", methods=["GET"])
    def coupling_runs(self, request, pk=None, *args, **kwargs):
        try:
            limit = int(request.query_params.get("limit") or COUPLING_DEFAULT_LIMIT)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "limit must be an integer"})
        limit = max(1, min(limit, COUPLING_MAX_LIMIT))
        location, account = self._find_location(request, pk=pk)
        if not location:
            return RequestFailed({"reason": "Location not found"}, status=404)
        db_name = location_db(location, account)

        runs = list(ProgeoCouplingRun.objects.using(db_name).filter(device__location=location)
                    .order_by("-measured", "-id")[:limit])
        device_list = list(ProgeoDevice.objects.using(db_name).filter(pk__in={run.device_id for run in runs})
                           .order_by("mac", "pk"))
        firsts = {device.pk: device.first_sensor_order or 1 for device in device_list}
        # By input (sensor_order = first_sensor_order + input - 1), like the runs' lists.
        points = {}
        for device_id, order, name in (ProgeoMeasurePoint.objects.using(db_name)
                                       .filter(device_id__in=firsts).values_list("device_id", "sensor_order", "name")):
            points.setdefault(device_id, {})[order - firsts[device_id] + 1] = name
        devices = []
        for device in device_list:
            names = points.get(device.pk, {})
            size = max([device.sensor_count or 0, *names])
            devices.append({
                "id": device.pk,
                "name": device.mac or device.raw_hash,
                # By sensor_order - 1, like the runs' lists.
                "points": [names.get(order, str(order)) for order in range(1, size + 1)],
            })
        return RequestSuccess({
            "devices": devices,
            "runs": [_run_row(run) for run in runs],
            "limit": limit,
            "unit": "uV",
        })
