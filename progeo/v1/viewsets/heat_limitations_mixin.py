"""LocationViewSet: the heat limitations of a Lageplan - the areas and lines
the heatmap doesn't spread across - and its sigma and exponent."""
import os
import posixpath
import uuid

from django.conf import settings
from django.db import transaction
from rest_framework.decorators import action
from rest_framework.response import Response

from progeo.helper import cad_import, plan_detect
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.cacher import forget_location_answers
from progeo.helper.project_dbs import location_db
from progeo.v1.models import HEAT_LIMITATION_MAX_POINTS, ProgeoLageplan
from progeo.v1.viewsets.location_common import target_lageplan


class HeatLimitationsMixin:
    """The heat-limitation actions of LocationViewSet
    (/v1/location/<pk>/heat-limitations/..., heat-sigma, heat-exponent).
    The location lookups (_staff_location) are the viewset's."""

    @staticmethod
    def _lageplan_url(lageplan):
        """The same media URL the location serializer gives a Lageplan."""
        if lageplan.lageplan and getattr(lageplan.lageplan, "name", ""):
            return posixpath.join("media", "uploads", lageplan.lageplan.name)
        return None

    def _heat_limitations_data(self, request, pk):
        """Staff: the location's Lageplans with their heat limitations plus the
        target plan's list - for copying areas to another plan/location."""
        location, account = self._staff_location(request, pk)
        db_name = location_db(location, account)
        lageplans = list(
            ProgeoLageplan.objects.using(db_name).filter(location=location).order_by(*ProgeoLageplan.ORDER)
        )
        lageplan_id = request.query_params.get("lageplan_id")
        target = None
        if lageplans or lageplan_id not in (None, ""):
            target = target_lageplan(db_name, location, lageplan_id)

        def areas(lageplan):
            return [area for area in (lageplan.heat_limitations or []) if isinstance(area, dict)] if lageplan else []

        return RequestSuccess({
            "location_id": location.pk,
            "lageplan_id": target.pk if target else None,
            "plans": [
                {
                    "id": lageplan.pk,
                    "name": lageplan.name,
                    "is_active": lageplan.is_active,
                    "url": self._lageplan_url(lageplan),
                    "heat_limitations": areas(lageplan),
                }
                for lageplan in lageplans
            ],
            "heat_limitations": areas(target),
        })

    def _edit_heat_limitations(self, request, pk, change):
        """Staff: `change(areas)` on the heat limitations of one of the
        location's Lageplans (`lageplan_id`, else the active one) - returns
        the new list of areas or an error response. Locked while it runs, so
        two editors don't drop each other's areas."""
        location, account = self._staff_location(request, pk)
        db_name = location_db(location, account)
        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))
        with transaction.atomic(using=db_name):
            lageplan = ProgeoLageplan.objects.using(db_name).select_for_update().get(pk=lageplan.pk)
            areas = [area for area in (lageplan.heat_limitations or []) if isinstance(area, dict)]
            result = change(areas)
            if isinstance(result, Response):
                return result
            lageplan.heat_limitations = result
            lageplan.save(using=db_name, update_fields=["heat_limitations"])
        return RequestSuccess({"lageplan_id": lageplan.pk, "heat_limitations": lageplan.heat_limitations})

    @action(detail=True, url_path="heat-limitations", methods=["GET", "POST"])
    def heat_limitations(self, request, pk=None, *args, **kwargs):
        """Staff: GET lists the location's plans with their heat limitations
        (and, with `lageplan_id`, that plan's areas - else the active one);
        POST creates a heat limitation of a Lageplan - an area the heatmap's
        heat field is limited to - or, with `id`, replaces that one:
        POST {lageplan_id, id?, name?, kind?, points: [[x, y], ...]}
        (normalized to the plan image; kind "cutout" or "barrier" - see
        ProgeoLageplan.clean_heat_limitation)."""
        if request.method == "GET":
            return self._heat_limitations_data(request, pk)
        area, reason = ProgeoLageplan.clean_heat_limitation(request.data)
        if reason:
            return RequestFailed({"reason": reason})
        area_id = request.data.get("id")

        def change(areas):
            if area_id in (None, ""):
                return [*areas, {"id": uuid.uuid4().hex[:12], **area}]
            if not any(existing.get("id") == area_id for existing in areas):
                return RequestFailed({"reason": "Heat limitation not found"})
            return [{"id": area_id, **area} if existing.get("id") == area_id else existing for existing in areas]

        return self._edit_heat_limitations(request, pk, change)

    @action(detail=True, url_path="heat-sigma", methods=["POST"])
    def heat_sigma(self, request, pk=None, *args, **kwargs):
        """Staff: the heatmap's kernel width (σ) of one of the location's
        Lageplans - POST {lageplan_id, sigma}; `sigma` null (or empty) means
        "Auto σ". Everyone's heatmap of that plan uses it."""
        location, account = self._staff_location(request, pk)
        raw = request.data.get("sigma")
        sigma = None
        if raw not in (None, ""):
            try:
                sigma = float(raw)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "sigma must be a number or null"})
            if not ProgeoLageplan.HEAT_SIGMA_MIN <= sigma <= ProgeoLageplan.HEAT_SIGMA_MAX:
                return RequestFailed({
                    "reason": f"sigma must lie between {ProgeoLageplan.HEAT_SIGMA_MIN} and {ProgeoLageplan.HEAT_SIGMA_MAX}"
                })
            sigma = round(sigma, 4)
        db_name = location_db(location, account)
        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))
        ProgeoLageplan.objects.using(db_name).filter(pk=lageplan.pk).update(heat_sigma=sigma)
        forget_location_answers()  # update() sends no post_save
        return RequestSuccess({"lageplan_id": lageplan.pk, "heat_sigma": sigma})

    @action(detail=True, url_path="heat-exponent", methods=["POST"])
    def heat_exponent(self, request, pk=None, *args, **kwargs):
        """Staff: the heatmap's "Potenzierungsfaktor" of one of the
        location's Lageplans - POST {lageplan_id, exponent}; `exponent` null
        (or empty, or 1) means linear. Everyone's heatmap of that plan uses
        it (only staff see its slider)."""
        location, account = self._staff_location(request, pk)
        raw = request.data.get("exponent")
        exponent = None
        if raw not in (None, ""):
            try:
                exponent = float(raw)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "exponent must be a number or null"})
            if not ProgeoLageplan.HEAT_EXPONENT_MIN <= exponent <= ProgeoLageplan.HEAT_EXPONENT_MAX:
                return RequestFailed({
                    "reason": f"exponent must lie between {ProgeoLageplan.HEAT_EXPONENT_MIN:g} "
                              f"and {ProgeoLageplan.HEAT_EXPONENT_MAX:g}"
                })
            exponent = round(exponent, 2)
            if exponent == ProgeoLageplan.HEAT_EXPONENT_MIN:
                exponent = None  # linear - the default
        db_name = location_db(location, account)
        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))
        ProgeoLageplan.objects.using(db_name).filter(pk=lageplan.pk).update(heat_exponent=exponent)
        forget_location_answers()  # update() sends no post_save
        return RequestSuccess({"lageplan_id": lageplan.pk, "heat_exponent": exponent})

    @action(detail=True, url_path="heat-limitations/delete", methods=["POST"])
    def heat_limitations_delete(self, request, pk=None, *args, **kwargs):
        """Staff: delete a heat limitation - POST {lageplan_id, id}."""
        area_id = request.data.get("id")
        if area_id in (None, ""):
            return RequestFailed({"reason": "id required"})

        def change(areas):
            remaining = [existing for existing in areas if existing.get("id") != area_id]
            if len(remaining) == len(areas):
                return RequestFailed({"reason": "Heat limitation not found"})
            return remaining

        return self._edit_heat_limitations(request, pk, change)

    @action(detail=True, url_path="heat-limitations/detect", methods=["POST"])
    def heat_limitations_detect(self, request, pk=None, *args, **kwargs):
        """Staff: proposed heat limitations of a Lageplan (wizard step 6,
        helper/plan_detect.py) - POST {lageplan_id}: every field green lines
        enclose on the plan (source "marked": each field of a green grid,
        nested outlines each their own),
        else the outlines of the buildings on the plan holding its measure
        points (placed by the stored alignment), every area with at least
        one sensor inside; sensors outside every outline get an area around
        their cluster.
        Nothing is stored - heat-limitations/replace/ does that."""
        location, account = self._staff_location(request, pk)
        db_name = location_db(location, account)
        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))
        root = os.path.realpath(settings.UPLOAD_DIR)
        name = lageplan.lageplan.name if lageplan.lageplan else ""
        path = os.path.realpath(os.path.join(root, name))
        if not name or not path.startswith(root + os.sep) or not os.path.isfile(path):
            return RequestFailed({"reason": "The Lageplan has no image"})
        try:
            plan_image = plan_detect.load_plan_image(path)
            segments = plan_detect.plan_segments(cad_import.points_on_plan(location, db_name, lageplan))
            sensors = plan_detect.sensor_fractions(segments, plan_detect.plan_alignment(lageplan), plan_image.size)
            if not sensors:
                return RequestFailed({"reason": "The Lageplan has no measure points"})
            detection = plan_detect.detect_heat_limitations(plan_image, sensors, HEAT_LIMITATION_MAX_POINTS)
        except plan_detect.PlanDetectError as exc:
            return RequestFailed({"reason": str(exc)})
        return RequestSuccess({
            "lageplan_id": lageplan.pk,
            # "source" (outline | cluster), not "kind": that is the heat
            # limitation's kind (area | cutout | barrier) - the proposals go
            # to heat-limitations/replace/ as they are.
            "areas": [
                {"name": area.name, "points": area.points, "sensors": area.sensors, "source": area.kind}
                for area in detection.areas
            ],
            "sensors": detection.sensors,
            "clustered": detection.clustered,
            # Tables of the plan are never areas; sensors placed on them are left out.
            "tables": len(detection.tables or []),
            "in_tables": detection.in_tables,
        })

    @action(detail=True, url_path="heat-limitations/replace", methods=["POST"])
    def heat_limitations_replace(self, request, pk=None, *args, **kwargs):
        """Staff: replace the heat limitations of a Lageplan - POST
        {lageplan_id, areas: [{name?, points, kind?}, ...]} (e.g. the
        proposals of heat-limitations/detect/); each gets a new id. Replaced
        are the areas and the kinds sent - detected areas keep the cut-outs
        and hard borders drawn by hand."""
        raw = request.data.get("areas")
        if not isinstance(raw, list):
            return RequestFailed({"reason": "areas must be a list"})
        cleaned = []
        for data in raw:
            area, reason = ProgeoLageplan.clean_heat_limitation(data)
            if reason:
                return RequestFailed({"reason": reason})
            cleaned.append({"id": uuid.uuid4().hex[:12], **area})
        replaced = {"area", *(area.get("kind", "area") for area in cleaned)}

        def change(areas):
            return [area for area in areas if area.get("kind", "area") not in replaced] + cleaned

        return self._edit_heat_limitations(request, pk, change)
