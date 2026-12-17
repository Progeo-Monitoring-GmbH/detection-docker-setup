import csv
import hashlib
import math
import os
import time
from datetime import timedelta

from django.conf import settings
from django.core.cache import cache
from django.core.files.storage import FileSystemStorage
from django.db import connections, transaction
from django.db.models import (
    BooleanField,
    Count,
    ExpressionWrapper,
    Max,
    Q,
)
from django.http import HttpResponse
from django.utils import timezone
from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import (
    has_module_permissions,
    permission_denied_response,
    require_module_permissions,
    require_staff_permissions,
)
from progeo.helper import account_members, device_overview, device_thresholds
from progeo.helper.account_db import account_db, default_account
from progeo.helper.basics import (
    RequestError,
    RequestFailed,
    RequestSuccess,
    dlog,
    ilog,
    save_check_dir,
    spreadsheet_safe,
)
from progeo.helper.cacher import (
    cache_save_and_return,
    forget_location_answers,
    search_cache,
)
from progeo.helper.device_kinds import device_kinds
from progeo.helper.heatmap_frames import device_starts, sensor_values
from progeo.helper.legacy.geo import GeoHelper, has_position
from progeo.helper.location_access import (
    can_see_location,
    configured_accounts,
    is_account_member,
    is_staff_admin,
    listed_locations,
    location_q,
    resolve_request_accounts,
    visible_location_filters,
)
from progeo.helper.messenger import messenger_service
from progeo.helper.project_dbs import (
    location_db,
    locations_by_db,
    map_databases,
    split_enabled,
)
from progeo.v1.creator import save_lageplan_upload
from progeo.v1.models import (
    Account,
    EMail,
    OutboundMessage,
    ProgeoAlarm,
    ProgeoDevice,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
)
from progeo.v1.serializers import (
    DeviceSerializer,
    LocationSerializer,
    ProgeoLocationMinSerializer,
    ProgeoMeasurePointSerializer,
    first_measurement_at,
    location_prefetches,
    prepare_locations,
    with_measurement_stats,
)
from progeo.v1.viewsets.coupling_runs_mixin import CouplingRunsMixin
from progeo.v1.viewsets.heat_limitations_mixin import HeatLimitationsMixin
from progeo.v1.viewsets.heatmap_v2_mixin import HeatmapV2Mixin
from progeo.v1.viewsets.location_access_mixin import LocationAccessMixin
from progeo.v1.viewsets.location_common import (
    as_bool,
    days_window,
    db_datetime,
    lean,
    location_data,
    target_lageplan,
    window_days,
)
from progeo.v1.viewsets.location_export_mixin import LocationExportMixin
from progeo.v1.viewsets.location_help_mixin import LocationHelpMixin
from progeo.v1.viewsets.location_measurements_mixin import LocationMeasurementsMixin
from progeo.v1.viewsets.location_site_photos_mixin import LocationSitePhotosMixin
from progeo.v1.viewsets.noise_profiles_mixin import NoiseProfilesMixin
from progeo.v1.viewsets.progeo_model_viewset import ProgeoModalViewSet
from progeo.v1.viewsets.setup_viewset import _get_controller_account

# Geo- and address fields that can be exported / imported (updated) via the
# dedicated geo_export / geo_import routes. `id`/`project_id` are used for
# matching on import and are always included in the export.
LOCATION_GEO_FIELDS = [
    "name",
    "address",
    "plz",
    "city",
    "manager",
    "telefon",
    "mail",
    "latitude",
    "longitude",
    "alarm_threshold",
]

LOCATION_GEO_CSV_FIELDS = ["id", "project_id", *LOCATION_GEO_FIELDS]

# Saving a changed address looks its position up again (perform_update) -
# within the request, so the Objekt tab's map follows at once; Nominatim gets
# less time than in the batch jobs.
GEOCODE_ADDRESS_FIELDS = ("address", "plz", "city", "country")
GEOCODE_SAVE_TIMEOUT = 8
# Verwaltung: how long the open-alarm severity of a database's locations is
# reused (_worst_open_severity) - alarms are evaluated every 15 minutes.
OVERVIEW_SEVERITY_CACHE_SECONDS = 120
# Largest chunk of admin_overview (?limit=) - the Verwaltung asks for less.
ADMIN_OVERVIEW_MAX_CHUNK = 1000


class LocationViewSet(
    LocationAccessMixin,
    HeatLimitationsMixin,
    LocationMeasurementsMixin,
    HeatmapV2Mixin,
    LocationExportMixin,
    LocationHelpMixin,
    LocationSitePhotosMixin,
    NoiseProfilesMixin,
    CouplingRunsMixin,
    ProgeoModalViewSet,
):
    """The locations (Objekte): list, map, details, readiness, measure points,
    geo data and the Verwaltung. By topic in mixins: access rules
    (LocationAccessMixin), heat limitations (HeatLimitationsMixin),
    measurements, heatmap and climate (LocationMeasurementsMixin), CSV/PDF
    export (LocationExportMixin), site photos (LocationSitePhotosMixin),
    noise profiles and coupling runs."""

    serializer_class = LocationSerializer
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    @staticmethod
    def _resolve_request_accounts(request):
        """All accounts the current user has access to (a user can belong to
        several accounts, each backed by its own database) - via membership
        or single-access ProgeoAccess rows, see helper/location_access.py."""
        return resolve_request_accounts(request, fallback_account=default_account() or _get_controller_account())

    @classmethod
    def _primary_account(cls, request):
        """Best-effort single account for actions that must pick one context
        (e.g. create). Falls back to the first of the resolved accounts."""
        accounts = cls._resolve_request_accounts(request)
        return accounts[0] if accounts else None

    @classmethod
    def _find_location(cls, request, pk=None, project_id=None):
        """Look up a location by pk or project_id across every account the
        user has access to, since ids are only unique within one account's db."""
        from progeo.helper.project_portal import main_location

        if pk is not None:
            # A pk out of a body or query (?location=abc) - the routes only let digits through.
            try:
                pk = int(pk)
            except (TypeError, ValueError):
                return None, None
        user = getattr(request, "user", None)
        for account in cls._resolve_request_accounts(request):
            qs = ProgeoLocation.objects.using(account_db(account)).filter(location_q(user, account))
            # By number: the project's main location (numbers aren't unique).
            location = qs.filter(pk=pk).first() if pk is not None else main_location(qs.filter(project_id=project_id))
            if location:
                return location, account

        # Staff-wide fallback: lets a staff/admin user act on a location
        # outside their own bound account (e.g. the Verwaltung cross-tenant
        # dashboard's permissions modal, reusing access/access_delete as-is).
        if user and is_staff_admin(user):
            for account in configured_accounts():
                qs = ProgeoLocation.objects.using(account_db(account)).filter(account=account)
                location = (
                    qs.filter(pk=pk).first() if pk is not None else main_location(qs.filter(project_id=project_id))
                )
                if location:
                    return location, account
        return None, None

    @classmethod
    def _location(cls, request, pk=None, project_id=None):
        """_find_location for an action that needs the location: without one
        the request ends with "Location not found" (RequestError)."""
        location, account = cls._find_location(request, pk=pk, project_id=project_id)
        if not location:
            raise RequestError("Location not found")
        return location, account

    @classmethod
    def _find_project_locations(cls, request, project_ids):
        """_find_location(project_id=...) for many numbers at once:
        {project_id: location} of the numbers whose main location the user may
        open - the same accounts, order and staff fallback, but one query per
        account instead of one per number (the manuSensor project list)."""
        from progeo.helper.project_portal import MAIN_ORDER

        user = getattr(request, "user", None)
        wanted = set(project_ids)
        found = {}

        def scan(account, scope):
            missing = wanted - found.keys()
            if not missing:
                return
            rows = (
                ProgeoLocation.objects.using(account_db(account))
                .filter(scope, project_id__in=missing).order_by("project_id", *MAIN_ORDER)
            )
            for location in rows:
                # Ordered like main_location(): a number's first row is its main location.
                found.setdefault(location.project_id, location)

        for account in cls._resolve_request_accounts(request):
            scan(account, location_q(user, account))
        if user and is_staff_admin(user):
            for account in configured_accounts():
                scan(account, Q(account=account))
        return found

    def get_object(self):
        """The location of a detail route (retrieve/update/destroy) in any of
        the user's accounts - get_queryset() covers the first account only,
        so a location of another one (a second membership, a single access,
        staff opening any) was a 404. Its account is kept for the answer
        (self.object_account)."""
        from django.http import Http404

        if "project_id" in self.kwargs:
            # /v1/location/project/<project_id>/ (retrieve_by_project).
            location, account = self._find_location(self.request, project_id=int(self.kwargs["project_id"]))
        else:
            location, account = self._find_location(self.request, pk=self.kwargs.get(self.lookup_field))
        if location is None:
            raise Http404
        if not split_enabled():
            # The measurement stats the serializer shows (get_queryset annotates them).
            location = with_measurement_stats(
                ProgeoLocation.objects.using(location._state.db).filter(pk=location.pk)
            ).first()
        self.check_object_permissions(self.request, location)
        self.object_account = account
        return location

    @require_module_permissions("module_locations_enabled")
    def list(self, request, *args, **kwargs):
        if not split_enabled():
            return super().list(request, *args, no_cache=False, **kwargs)
        # Split: measurement stats and lageplans per project database
        # (prepare_locations) - one SQL statement can't span databases.
        cache_key, _cache = search_cache(request)
        if _cache:
            return _cache
        locations = prepare_locations(self.filter_queryset(self.get_queryset()), self._primary_account(request))
        return cache_save_and_return(
            cache_key, LocationSerializer(locations, many=True, context={"request": request}).data
        )

    @require_module_permissions("module_locations_enabled")
    @action(detail=False, url_path="project-types", methods=["GET"])
    def project_types(self, request, *args, **kwargs):
        """The fixed ProgeoLocation.PROJECT_TYPE_CHOICES enum, so the Objekt
        tab's "Produkt" dropdown reads its options from the backend instead
        of hardcoding them client-side."""
        return RequestSuccess({
            "project_types": [
                {"value": value, "label": label}
                for value, label in ProgeoLocation.PROJECT_TYPE_CHOICES.choices
            ],
        })

    @require_module_permissions("module_locations_enabled")
    @action(detail=False, url_path="min", methods=["GET"])
    def min_list(self, request, *args, **kwargs):
        # This feeds the location pickers on almost every page. Only the
        # serializer's columns are read: selecting all 30 ProgeoLocation
        # columns was one of the hottest default-database statements.
        #
        # Who sees what (location_access.listed_locations): superusers every
        # location; staff and customers those of their accounts plus the ones
        # granted to them one by one.
        data = []
        fields = (
            "id", "project_id", "name", "city", "plz", "address", "country",
            "manager", "telefon", "mail", "project_type", "parent_location", "merged_at",
        )
        # Staff see the readiness score next to the names (location_readiness).
        staff = is_staff_admin(getattr(request, "user", None))
        # Staff and customer admins: the customer's project number (shown and searched).
        project_nr = account_members.sees_customer_project_nr(getattr(request, "user", None))
        extra_fields = (("readiness_score",) if staff else ()) + (("customer_project_nr",) if project_nr else ())
        # Two aliases of one physical database (the test settings) list it once.
        seen = set()
        for account, scope in listed_locations(request.user):
            config = connections.settings[account_db(account)]
            physical = (config.get("HOST"), config.get("PORT"), config.get("NAME"))
            locations = [
                location for location in ProgeoLocation.objects.using(account_db(account)).filter(scope)
                .only(*fields, *extra_fields)
                if (physical, location.pk) not in seen
            ]
            seen.update((physical, location.pk) for location in locations)
            rows = ProgeoLocationMinSerializer(locations, many=True).data
            # Merged projects (helper/location_merge.py): the overview shows
            # one row per project - the parent with its number of parts
            # (an older merge that moved nothing). Projects merged into it
            # (devices moved, "merged") are listed for staff only - counted
            # apart (merged_count), the main project is a plain project.
            parts, merged = {}, {}
            for parent_id, is_merged, count in (
                ProgeoLocation.objects.using(account_db(account))
                .filter(parent_location_id__in=[location.pk for location in locations])
                .annotate(is_merged=ExpressionWrapper(Q(merged_at__isnull=False), output_field=BooleanField()))
                .values("parent_location_id", "is_merged").annotate(count=Count("pk"))
                .values_list("parent_location_id", "is_merged", "count")
            ):
                (merged if is_merged else parts)[parent_id] = count
            for row, location in zip(rows, locations, strict=False):
                row["parent_location"] = location.parent_location_id
                row["part_count"] = parts.get(location.pk, 0)
                row["merged"] = location.merged_at is not None
                if staff:
                    row["merged_count"] = merged.get(location.pk, 0)
            if staff:
                for row, location in zip(rows, locations, strict=False):
                    row["readiness_score"] = location.readiness_score
            if project_nr:
                for row, location in zip(rows, locations, strict=False):
                    row["customer_project_nr"] = location.customer_project_nr
            data.extend(rows)
        return Response(data=data)

    # The fields of a location the map (LocationsMapView) shows.
    MAP_FIELDS = ("id", "project_id", "name", "address", "plz", "city", "manager", "telefon", "mail",
                  "latitude", "longitude", "purgeable")
    # Databases per chunk - like the device statistics (device_inventory.CHUNK_DATABASES).
    MAP_CHUNK_DATABASES = 40
    MAP_ACTIVITY_SECONDS = 120

    def _map_groups(self, request):
        """(locations, [(database, [locations])] sorted by database) of the
        user's primary account - the chunks slice that list. Not
        get_queryset(): with the split off it annotates the full stats."""
        account = self._primary_account(request)
        if not account:
            return [], []
        locations = list(
            ProgeoLocation.objects.using(account_db(account))
            .filter(location_q(request.user, account))
            .only(*self.MAP_FIELDS)
            .order_by("id")
        )
        return locations, sorted(locations_by_db(locations, account).items())

    def _map_chunk_key(self, request, index, groups):
        """Cache key of a chunk: the user (what it may see) and the chunk's
        databases and locations - a changed list makes a new key."""
        content = ";".join(f"{db}:{','.join(str(loc.pk) for loc in group)}" for db, group in groups)
        digest = hashlib.md5(content.encode(), usedforsecurity=False).hexdigest()
        return f"progeo:location-map:{request.user.pk}:{index}:{digest}"

    def _map_chunks(self, groups):
        size = self.MAP_CHUNK_DATABASES
        return [groups[start:start + size] for start in range(0, len(groups), size)]

    @require_module_permissions("module_locations_enabled")
    @action(detail=False, url_path="map", methods=["GET"])
    def map_locations(self, request, *args, **kwargs):
        """The location map (LocationsMapView), in chunks like the device
        statistics - ~1000 project databases take far too long for one request.

        Without `chunk`: the locations at once (MAP_FIELDS, from the
        account database only) and `chunks`/`databases` to scan; when every
        chunk is cached, `activity` already holds them all (`chunks` 0).
        `chunk=<k>`: `activity` {location id: [device count, last measurement]}
        of the k-th MAP_CHUNK_DATABASES databases (location_activity), cached
        for MAP_ACTIVITY_SECONDS. Locations without devices are left out."""
        from progeo.v1.serializers import location_activity

        locations, groups = self._map_groups(request)
        chunks = self._map_chunks(groups)

        chunk_param = request.query_params.get("chunk")
        if chunk_param is not None:
            try:
                index = int(chunk_param)
            except ValueError:
                return RequestFailed({"reason": "Invalid chunk"})
            if not 0 <= index < len(chunks):
                return RequestFailed({"reason": f"Chunk {index} out of range (0..{len(chunks) - 1})"})
            key = self._map_chunk_key(request, index, chunks[index])
            activity = cache.get(key)
            if activity is None:
                activity = {
                    str(pk): [count, last.isoformat() if last else None]
                    for pk, (count, last) in location_activity(dict(chunks[index])).items()
                }
                cache.set(key, activity, self.MAP_ACTIVITY_SECONDS)
            return Response(data={"chunk": index, "databases": len(chunks[index]), "activity": activity})

        cached = [cache.get(self._map_chunk_key(request, index, chunk)) for index, chunk in enumerate(chunks)]
        complete = all(part is not None for part in cached)
        activity = {}
        if complete:
            for part in cached:
                activity.update(part)
        return Response(data={
            "locations": [{field: getattr(location, field) for field in self.MAP_FIELDS} for location in locations],
            "databases": len(groups),
            "chunks": 0 if complete else len(chunks),
            "activity": activity,
        })

    # Ids per GET /v1/location/flags/ request.
    FLAGS_MAX_IDS = 500

    @require_staff_permissions()
    @action(detail=False, url_path="flags", methods=["GET"])
    def flags(self, request, *args, **kwargs):
        """Staff: the "switched off" flags of locations, for the striped rows of
        every location table - ?ids=1,2,3 -> {"flags": {id: {notifications_disabled,
        purgeable, readiness_score, account_id}}}. Read from "default" (where
        both are switched), ids not there from the configured accounts'
        databases; unknown ids are left out. account_id: the account column
        of the location tables (superusers change it there, see `account`)."""
        try:
            ids = {int(value) for value in request.query_params.get("ids", "").split(",") if value.strip()}
        except ValueError:
            return RequestFailed({"reason": "ids must be numbers"})
        if len(ids) > self.FLAGS_MAX_IDS:
            return RequestFailed({"reason": f"At most {self.FLAGS_MAX_IDS} ids per request"})
        fields = ("pk", "notifications_disabled", "purgeable", "readiness_score", "account_id")
        found = {}
        databases = ["default", *(account_db(account) for account in configured_accounts())]
        for database in dict.fromkeys(databases):
            missing = ids - set(found)
            if not missing:
                break
            for pk, notifications_disabled, purgeable, readiness_score, account_id in (
                ProgeoLocation.objects.using(database).filter(pk__in=missing).values_list(*fields)
            ):
                found[pk] = {"notifications_disabled": notifications_disabled, "purgeable": purgeable,
                             "readiness_score": readiness_score, "account_id": account_id}
        return RequestSuccess({"flags": {str(pk): value for pk, value in found.items()}})

    @require_staff_permissions()
    @action(detail=True, url_path="readiness", methods=["GET"])
    def readiness(self, request, pk=None, *args, **kwargs):
        """Staff: the "is the location ready?" checklist of one location
        (helper/location_readiness.py), checked now and stored with it -
        {location, score, level, checks: [{key, group, weight, optional,
        status, values}], at}."""
        from progeo.helper.location_readiness import check_location

        location, account = self._location(request, pk)
        result = check_location(location, account)
        return RequestSuccess({
            "location": {"id": location.pk, "project_id": location.project_id, "name": location.name,
                         "purgeable": location.purgeable},
            **result,
        })

    @require_staff_permissions()
    @action(detail=True, url_path="readiness/airtable", methods=["POST"])
    def readiness_airtable(self, request, pk=None, *args, **kwargs):
        """Staff, checklist "Mit Airtable verknüpft" -> "Beheben": load the
        location's Airtable project (by its link, else its project number)
        and what it would change (airtable_locations.link_location).

        POST {} -> {"airtable": {status: "preview" | "unchanged" |
        "not_found", changes: [{field, old, new}], project_id}} - nothing
        saved; the user confirms the changes.
        POST {"accept": {field: new value, ...}} -> the confirmed changes
        saved (where Airtable still has that value), the location checked
        again: the readiness answer plus "airtable": {status, fields,
        skipped, changes}."""
        from progeo.helper.airtable_locations import AirtableSyncError, link_location
        from progeo.helper.location_readiness import check_location

        location, account = self._location(request, pk)
        accept = request.data.get("accept") if isinstance(request.data, dict) else None
        if accept is not None and not isinstance(accept, dict):
            return RequestFailed({"reason": "accept must be an object {field: value}"})
        try:
            linked = link_location(location, account_db(account), accept=accept)
        except AirtableSyncError as exc:
            return RequestFailed({"reason": str(exc)})
        if accept is None:
            return RequestSuccess({"airtable": linked})
        result = check_location(location, account, airtable=False)
        return RequestSuccess({
            "location": {"id": location.pk, "project_id": location.project_id, "name": location.name,
                         "purgeable": location.purgeable},
            **result,
            "airtable": linked,
        })

    @require_staff_permissions()
    @action(detail=False, url_path="readiness", methods=["GET"])
    def readiness_list(self, request, *args, **kwargs):
        """Staff: the stored scores of every location of the configured
        accounts, lowest first - {"locations": [{id, project_id, name,
        score, level, at, failed: [check keys]}]}. Locations never checked
        have score None (run the location_readiness command)."""
        from progeo.helper.location_readiness import CHECK_KEYS, FAIL, level_of

        rows = {}
        for database in dict.fromkeys(account_db(account) for account in configured_accounts()):
            for location in ProgeoLocation.objects.using(database).only(
                "id", "project_id", "name", "city", "purgeable", "readiness_score", "readiness_checks", "readiness_at",
            ):
                if location.pk in rows:
                    continue
                checks = location.readiness_checks if isinstance(location.readiness_checks, list) else []
                rows[location.pk] = {
                    "id": location.pk, "project_id": location.project_id, "name": location.name,
                    "city": location.city, "purgeable": location.purgeable,
                    "score": location.readiness_score, "level": level_of(location.readiness_score),
                    "at": location.readiness_at,
                    # Only checks still run - a stored result can name dropped ones.
                    "failed": [check.get("key") for check in checks
                               if isinstance(check, dict) and check.get("status") == FAIL
                               and check.get("key") in CHECK_KEYS],
                }
        ordered = sorted(rows.values(), key=lambda row: (row["score"] is not None, row["score"] or 0, row["id"]))
        return RequestSuccess({"locations": ordered})

    @require_module_permissions("module_locations_enabled")
    @require_staff_permissions()
    @action(detail=True, url_path="purgeable", methods=["POST"])
    def purgeable(self, request, pk=None, *args, **kwargs):
        """Staff mark a stale / never-measured location as purgeable
        ({purgeable: true}), or unmark it ({purgeable: false} = reviewed,
        kept; null = not reviewed). Only the flag - a later script deletes
        the marked locations. Saved in the account database (mirrored into
        the project database), patched into the cached device statistics."""
        from progeo.helper.device_inventory import mark_location_in_snapshot
        from progeo.helper.readiness_qa import purgeable_changed
        from progeo.v1.viewsets.status_viewset import _request_accounts

        data = request.data if hasattr(request.data, "get") else {}
        if "purgeable" not in data:
            return RequestFailed({"reason": "purgeable must be true, false or null"})
        value = data.get("purgeable")
        if isinstance(value, str):
            value = {"true": True, "1": True, "false": False, "0": False, "null": None, "": None}.get(
                value.strip().lower(), "invalid")
        if value not in (True, False, None):
            return RequestFailed({"reason": "purgeable must be true, false or null"})
        location, account = self._location(request, pk)
        qa = None
        if location.purgeable != value:
            location.purgeable = value
            location.save(using=account_db(account), update_fields=["purgeable"])
            ilog(f"[locations] location {location.pk} ({location.name}) purgeable={value} "
                 f"by {request.user.username}")
            # The readiness scoreboard: marking gains points, taking back one's own mark returns them.
            qa = purgeable_changed(location, request.user, value)
        mark_location_in_snapshot([a for a in _request_accounts(request) if a], location.pk, purgeable=value)
        return RequestSuccess({"location": {"id": location.pk, "purgeable": location.purgeable}, "qa": qa})

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path="customer-project-nr", methods=["POST"])
    def customer_project_nr(self, request, pk=None, *args, **kwargs):
        """Staff and customer admins set the customer's own project number
        ({customer_project_nr: "..."}, at most 16 characters; blank clears
        it) - without module_locations_edit, which the rest of the Objekt tab
        needs. -> {"location": {id, customer_project_nr}}"""
        if not account_members.sees_customer_project_nr(getattr(request, "user", None)):
            return permission_denied_response(["module_customer_admin_enabled"])
        data = request.data if hasattr(request.data, "get") else {}
        raw = data.get("customer_project_nr")
        if raw is not None and not isinstance(raw, str | int):
            return RequestFailed({"reason": "customer_project_nr must be text"})
        value = str(raw or "").strip() or None
        max_length = ProgeoLocation._meta.get_field("customer_project_nr").max_length
        if value is not None and len(value) > max_length:
            return RequestFailed({"reason": f"customer_project_nr has at most {max_length} characters",
                                  "code": "too_long"})
        location, account = self._location(request, pk)
        if location.customer_project_nr != value:
            location.customer_project_nr = value
            location.save(using=account_db(account), update_fields=["customer_project_nr"])
            forget_location_answers()
            ilog(f"[locations] location {location.pk} ({location.name}) customer_project_nr={value!r} "
                 f"by {request.user.username}")
        return RequestSuccess({"location": {"id": location.pk, "customer_project_nr": location.customer_project_nr}})

    @action(detail=True, url_path="account", methods=["POST"])
    def change_account(self, request, pk=None, *args, **kwargs):
        """Superuser (not staff): move the location to another account
        ({account_id}) - the account column of the location tables. The
        locations hanging under it (parts of a merged project, sub-locations)
        move along, so a project never spans two accounts. Only the account
        changes: devices, measurements and access rules stay with the location
        (its project database). Not into or out of the demo account - its
        locations live in a database of their own (account_db).
        -> {"location": {id, account_id, account_name}, "moved": [ids]}"""
        location, _account = self._superuser_location(request, pk)
        data = request.data if hasattr(request.data, "get") else {}
        try:
            account_id = int(data.get("account_id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "account_id required"})
        target = Account.objects.using("default").filter(pk=account_id).first()
        if target is None:
            return RequestFailed({"reason": "Account not found", "code": "unknown_account"})
        db_name = location._state.db or "default"
        if account_db(target) != db_name:
            return RequestFailed({"reason": "The account's locations live in another database",
                                  "code": "other_database"})

        # The location and everything under it (parent_location), cycles ignored.
        ids, frontier = [location.pk], [location.pk]
        while frontier:
            children = [
                child for child in ProgeoLocation.objects.using(db_name)
                .filter(parent_location_id__in=frontier).values_list("pk", flat=True)
                if child not in ids
            ]
            ids.extend(children)
            frontier = children
        moved = []
        with transaction.atomic(using=db_name):
            # save() per row, not update(): the post_save signal mirrors the
            # row into the project database (project_db_signals).
            for row in ProgeoLocation.objects.using(db_name).filter(pk__in=ids).exclude(account_id=target.pk):
                previous = row.account_id
                row.account = target
                row.save(using=db_name, update_fields=["account"])
                moved.append(row.pk)
                ilog(f"[locations] location {row.pk} ({row.name}) account {previous} -> {target.pk} "
                     f"({target.name}) by {request.user.username}")
        if moved:
            transaction.on_commit(forget_location_answers, using=db_name)
        return RequestSuccess({
            "location": {"id": location.pk, "account_id": target.pk, "account_name": target.name},
            "moved": moved,
        })

    @require_module_permissions("module_locations_enabled")
    @action(detail=False, url_path="details", methods=["GET"])
    def details(self, request, *args, **kwargs):
        """Batch-load the full location fields (device/measurement counts,
        last measurement) for a set of ids, e.g. the rows currently visible
        on the paginated locations table after the fast `min` load - from
        every account of the user, like `min` lists them.
        `skip_lageplans=1` leaves out the lageplans (not needed for tables)."""
        ids_param = request.query_params.get("ids", "")
        try:
            ids = [int(value) for value in ids_param.split(",") if value.strip()]
        except ValueError:
            return RequestFailed({"reason": "ids must be a comma-separated list of integers"})
        if not ids:
            return Response(data=[])

        skip_lageplans = (request.query_params.get("skip_lageplans") or "").strip().lower() in {
            "1", "true", "yes", "on"
        }
        locations = []
        accounts = self._resolve_request_accounts(request)
        for db_name, (account, visible) in visible_location_filters(request.user, accounts).items():
            queryset = ProgeoLocation.objects.using(db_name).filter(visible, id__in=ids).order_by("id")
            if split_enabled():
                locations.extend(prepare_locations(queryset, account, lageplans=not skip_lageplans))
            else:
                locations.extend(
                    with_measurement_stats(queryset)
                    .prefetch_related(*location_prefetches(db_name, lageplans=not skip_lageplans))
                )
        data = LocationSerializer(
            locations, many=True, context={"skip_lageplans": skip_lageplans, "request": request}
        ).data
        return Response(data=data)

    @require_module_permissions("module_locations_enabled")
    def retrieve(self, request, pk=None, *args, **kwargs):
        cache_key, _cache = search_cache(request)
        if _cache:
            return _cache
        if not split_enabled():
            location = self.get_object()
            location.first_measurement_at = first_measurement_at(location, location._state.db)
            location.device_kinds = device_kinds(location, location._state.db)
            location.project_main = self._is_project_main(location)
            return cache_save_and_return(cache_key, self.get_serializer(location).data)
        location = self.get_object()
        account = self.object_account
        location = prepare_locations([location], account)[0]
        location.first_measurement_at = first_measurement_at(location, location_db(location, account))
        location.device_kinds = device_kinds(location, location_db(location, account))
        location.project_main = self._is_project_main(location)
        return cache_save_and_return(cache_key, LocationSerializer(location, context={"request": request}).data)

    def _is_project_main(self, location):
        """Whether /project/<its number>/ opens `location` for this user - the
        main location of its number among theirs (helper/project_portal.py);
        else the portal keeps its pk URL."""
        if location.project_id is None:
            return False
        main, _account = self._find_location(self.request, project_id=location.project_id)
        return main is not None and main.pk == location.pk and main._state.db == location._state.db

    @action(detail=False, url_path=r"project/(?P<project_id>[0-9]+)", methods=["GET"])
    def retrieve_by_project(self, request, project_id=None, *args, **kwargs):
        """The location with project number `project_id` - what retrieve
        answers (the portal: /project/<project_id>/...). get_object() reads
        the number from self.kwargs; the cache is per path, and
        forget_location_answers drops /v1/location/* - this one included."""
        return self.retrieve(request, *args, **kwargs)

    def _superuser_location(self, request, pk):
        """(location, account) - measurement maintenance is superuser-only
        (RequestError for anyone else, or without the location)."""
        if not getattr(request.user, "is_superuser", False):
            raise RequestError("Superuser access required", status=403)
        return self._location(request, pk)

    def _staff_location(self, request, pk):
        """(location, account) - heat-limitation maintenance is staff-only
        (is_staff or is_superuser), unlike the superuser-only maintenance
        actions (RequestError for anyone else, or without the location)."""
        if not is_staff_admin(request.user):
            raise RequestError("Staff access required", status=403)
        return self._location(request, pk)

    @action(detail=True, url_path="devices/names", methods=["GET", "POST"])
    def device_names(self, request, pk=None, *args, **kwargs):
        """Superuser: GET lists the location's devices with their custom name
        (ProgeoDevice.mac); POST {"devices": [{"id", "name"}]} renames just
        those devices (an empty name falls back to the hardware name)."""
        location, account = self._superuser_location(request, pk)
        db_name = location_db(location, account)
        queryset = ProgeoDevice.objects.using(db_name).filter(location=location).order_by("hardware", "id")

        if request.method == "GET":
            return RequestSuccess({
                "devices": [
                    {
                        "id": device.pk,
                        "name": device.mac or "",
                        "hardware": device.hardware,
                        "type": device.type,
                        "display_name": device.display_name,
                        # Which device a name is for: its precise model and hash
                        # (several "lht65" of one location look alike otherwise).
                        "model": device_overview.device_model_of(device),
                        "raw_hash": device.raw_hash,
                    }
                    for device in queryset
                ]
            })

        changes = request.data.get("devices") if hasattr(request.data, "get") else None
        if not isinstance(changes, list):
            return RequestFailed({"reason": "devices must be a list of {id, name}"})
        by_id = {device.pk: device for device in queryset}
        max_len = ProgeoDevice._meta.get_field("mac").max_length
        updates = []
        for change in changes:
            device = by_id.get(change.get("id")) if isinstance(change, dict) else None
            name = change.get("name") if isinstance(change, dict) else None
            if device is None or not isinstance(name, str):
                return RequestFailed({"reason": "unknown device or invalid name", "entry": change})
            name = name.strip()
            if len(name) > max_len:
                return RequestFailed({"reason": f"name is limited to {max_len} characters", "id": device.pk})
            device.mac = name or None
            updates.append(device)
        with transaction.atomic(using=db_name):
            for device in updates:
                device.save(using=db_name, update_fields=["mac"])
        return RequestSuccess({"updated": len(updates)})

    @action(detail=True, url_path="measurements/clean", methods=["POST"])
    def measurements_clean(self, request, pk=None, *args, **kwargs):
        """Delete every measurement of the location (alarms hang off their
        measurement and go with them). Devices, plans and points stay."""
        location, account = self._superuser_location(request, pk)
        with transaction.atomic(using=location_db(location, account)):
            deleted, _ = (
                ProgeoMeasurement.objects.using(location_db(location, account)).filter(device__location=location).delete()
            )
        return RequestSuccess({"deleted": deleted})

    @action(detail=True, url_path="measurements/export", methods=["GET"])
    def measurements_export(self, request, pk=None, *args, **kwargs):
        """All measurements of the location in the format of /v1/data/export/."""
        import json

        from progeo.v1.viewsets.data_transfer_viewset import (
            _concrete_fields,
            _serialize_instance,
        )

        location, account = self._superuser_location(request, pk)
        fields = _concrete_fields(ProgeoMeasurement)
        rows = [
            _serialize_instance("ProgeoMeasurement", fields, measurement)
            for measurement in ProgeoMeasurement.objects.using(location_db(location, account))
            .filter(device__location=location)
            .order_by("pk")
            .iterator()
        ]
        payload = json.dumps(
            {"models": ["ProgeoMeasurement"], "count": len(rows), "data": rows}, indent=2, default=str
        )
        response = HttpResponse(payload, content_type="application/json")
        response["Content-Disposition"] = f'attachment; filename="measurements_location_{location.pk}.json"'
        return response

    @action(detail=True, url_path="measurements/import", methods=["POST"])
    def measurements_import(self, request, pk=None, *args, **kwargs):
        """Import a measurement export (same format and update-or-create logic
        as /v1/data/import/). Only ProgeoMeasurement rows of this location's
        devices are accepted."""
        from progeo.v1.viewsets.data_transfer_viewset import (
            _concrete_fields,
            _row_to_kwargs,
        )

        location, account = self._superuser_location(request, pk)
        payload = request.data
        rows = payload.get("data") if isinstance(payload, dict) else payload
        if not isinstance(rows, list):
            return RequestFailed({"reason": 'Expected {"data": [...]} as returned by the export'})

        db_name = location_db(location, account)
        device_ids = set(
            ProgeoDevice.objects.using(db_name).filter(location=location).values_list("pk", flat=True)
        )
        fields = _concrete_fields(ProgeoMeasurement)
        created = updated = 0
        errors = []
        for index, row in enumerate(rows):
            if not isinstance(row, dict) or row.get("clazz") != "ProgeoMeasurement":
                errors.append({"index": index, "reason": "not a ProgeoMeasurement row"})
                continue
            if row.get("device") not in device_ids:
                errors.append({"index": index, "reason": "device does not belong to this location"})
                continue
            pk_value, row_kwargs = _row_to_kwargs(ProgeoMeasurement, fields, row)
            try:
                if pk_value is not None:
                    _obj, was_created = ProgeoMeasurement.objects.using(db_name).update_or_create(
                        pk=pk_value, defaults=row_kwargs
                    )
                else:
                    ProgeoMeasurement.objects.using(db_name).create(**row_kwargs)
                    was_created = True
            except Exception as exc:  # noqa: BLE001 - a failing row is reported, the import goes on
                errors.append({"index": index, "id": pk_value, "reason": str(exc)})
                continue
            created += int(was_created)
            updated += int(not was_created)
        return RequestSuccess(
            {"total": len(rows), "created": created, "updated": updated, "errors": errors}
        )

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path="measurepoints", methods=["GET", "POST"])
    def measurepoints(self, request, pk=None, *args, **kwargs):
        """
        Per-sensor threshold overrides (Einstellungen / Schwellwerte).

        GET  -> {"measurepoints": [ProgeoMeasurePointSerializer...],
                 "sensors": [{sensor_order, id, name, threshold}...]}
                "sensors" lists every sensor of the object - each existing
                ProgeoMeasurePoint plus every sensor reporting measurements
                (1-based, see _sensor_count) - so thresholds can be set for
                sensors that have no measure point yet (id null).
                ?days=N (1..MAX_HISTORY_DAYS) adds "max" per sensor: its
                highest alarm value |WP - EP| (get_pairs) of the last N days,
                null without a measurement - the Schwellwerte plot.
        POST -> set thresholds / switch sensors off (module_locations_edit):
                body {"points": [{"sensor_order": n, "threshold": <number|null>,
                "disabled": <bool>}]} (or a single {"sensor_order"|"id", ...}) -
                only the given fields change. Updates the sensor's
                ProgeoMeasurePoint, creating an unplaced one (position 0/0) if
                none exists. A null threshold clears the override so the point
                falls back to the object's alarm_threshold; a disabled sensor
                never triggers an alarm (helper/alarm_thresholds.py) - set on
                every point of the sensor. GET reports "disabled" per sensor.
        """
        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        points_qs = ProgeoMeasurePoint.objects.using(db_name).filter(location=location)

        if request.method == "GET":
            days = window_days(request)
            points = list(points_qs.order_by("sensor_order", "id"))
            by_order = {}
            for point in points:
                by_order.setdefault(point.sensor_order, point)  # the oldest point carries the threshold
            disabled_orders = {point.sensor_order for point in points if point.disabled}
            maxima = self._sensor_maxima(request, location, account, db_name, days) if days else {}
            sensor_orders = sorted(
                set(by_order) | set(maxima) | set(range(1, self._sensor_count(location, db_name) + 1))
            )
            return RequestSuccess({
                "measurepoints": ProgeoMeasurePointSerializer(points, many=True).data,
                "sensors": [
                    {
                        "sensor_order": order,
                        "id": by_order[order].pk if order in by_order else None,
                        "name": by_order[order].name if order in by_order else None,
                        "threshold": by_order[order].threshold if order in by_order else None,
                        "disabled": order in disabled_orders,
                        **({"max": maxima.get(order)} if days else {}),
                    }
                    for order in sensor_orders
                ],
                **({"days": days} if days else {}),
            })

        if not has_module_permissions(request.user, "module_locations_edit"):
            return permission_denied_response(["module_locations_edit"])

        entries = request.data.get("points")
        if entries is None:
            entries = [request.data]
        if not isinstance(entries, list):
            return RequestFailed({"reason": "points must be a list"})

        # Validate everything first so a bad entry doesn't leave a half-saved batch.
        changes = []
        for entry in entries:
            if not isinstance(entry, dict):
                return RequestFailed({"reason": "points must be objects"})
            # Only the given fields change: {"disabled": true} keeps the threshold.
            fields = {}
            if "threshold" in entry:
                threshold = entry.get("threshold")
                if threshold in (None, ""):
                    fields["threshold"] = None
                else:
                    try:
                        fields["threshold"] = float(threshold)
                    except (TypeError, ValueError):
                        return RequestFailed({"reason": "threshold must be a number"})
            if "disabled" in entry:
                if not isinstance(entry["disabled"], bool):
                    return RequestFailed({"reason": "disabled must be true or false"})
                fields["disabled"] = entry["disabled"]
            if not fields:
                return RequestFailed({"reason": "threshold or disabled required"})
            if entry.get("sensor_order") not in (None, ""):
                try:
                    sensor_order = int(entry.get("sensor_order"))
                except (TypeError, ValueError):
                    return RequestFailed({"reason": "sensor_order must be an integer"})
                if sensor_order < 1:
                    return RequestFailed({"reason": "sensor_order starts at 1"})
                changes.append((None, sensor_order, fields))
            else:
                try:
                    mp_id = int(entry.get("id"))
                except (TypeError, ValueError):
                    return RequestFailed({"reason": "sensor_order or id required"})
                if not points_qs.filter(pk=mp_id).exists():
                    return RequestFailed({"reason": "Measurement point not found"})
                changes.append((mp_id, None, fields))

        saved = []
        with transaction.atomic(using=db_name):
            for mp_id, sensor_order, fields in changes:
                if mp_id is not None:
                    points = [points_qs.get(pk=mp_id)]
                else:
                    # Every point of the sensor: alarms skip it if any is disabled
                    # (alarm_thresholds.load_sensor_thresholds) - enabling must reach all.
                    points = list(points_qs.filter(sensor_order=sensor_order).order_by("id"))
                    if not points:
                        # No measure point yet: create an unplaced one just to
                        # carry the setting (position fields are required).
                        point = ProgeoMeasurePoint(
                            location=location, sensor_order=sensor_order,
                            x=0, y=0, nx=0, ny=0, grid_x=0, grid_y=0, **fields,
                        )
                        point.save(using=db_name)
                        saved.append(point)
                        continue
                for index, point in enumerate(points):
                    # The threshold on the first point (the one alarms read), disabled on all.
                    update = {key: value for key, value in fields.items() if key == "disabled" or index == 0}
                    if not update:
                        continue
                    for key, value in update.items():
                        setattr(point, key, value)
                    point.save(using=db_name, update_fields=list(update))
                saved.append(points[0])
        # The controllers that check thresholds themselves get the new ones.
        device_thresholds.sync_location_on_commit(location, account_db(account),
                                                  user=request.user)

        serialized = ProgeoMeasurePointSerializer(saved, many=True).data
        return RequestSuccess({
            "measurepoints": serialized,
            # Single-entry callers read the one saved point here.
            "measurepoint": serialized[0] if len(serialized) == 1 else None,
        })

    @staticmethod
    def _sensor_maxima(request, location, account, db_name, days):
        """{sensor_order: highest alarm value |WP - EP|} over the last `days`
        days - by sensor_order like the heatmap (a device's pair 1 is its
        first_sensor_order)."""
        since, _until = days_window(days, None)
        starts = device_starts(location, db_name)
        measurements = (
            ProgeoMeasurement.for_account(account, using=db_name, user=request.user)
            .filter(device__location=location, last_fetched__gte=db_datetime(since))
            .order_by()
        )
        # raw_data only for the measurements whose samples come from it (see lean).
        stored = Q(eigenpotenzial__isnull=False, wirkpotenzial__isnull=False)
        maxima = {}
        for source in (measurements.filter(stored).defer("raw_data"), measurements.exclude(stored)):
            for measurement in source.iterator(chunk_size=500):
                for sensor, value in sensor_values(measurement, starts).items():
                    if value is not None and (sensor not in maxima or value > maxima[sensor]):
                        maxima[sensor] = value
        return maxima

    @staticmethod
    def _sensor_count(location, db_name, sample=50):
        """How many sensors the object's devices report (pairs per
        measurement), over its latest `sample` measurements."""
        measurements = lean(
            ProgeoMeasurement.objects.using(db_name)
            .filter(device__location=location)
            .order_by("-id")[:sample]
        )
        return max((len(measurement.get_pairs()) for measurement in measurements), default=0)

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path="devices", methods=["GET"])
    def devices(self, request, pk=None, *args, **kwargs):
        """
        Devices of this location (Einstellungen / Systemeinstellungen -
        Produkt/Dämpfungswiderstand are edited via the existing
        PATCH /v1/device/<pk>/, gated by module_devices_edit; this action
        only lists them under module_locations_enabled so Einstellungen
        doesn't need module_devices_enabled just to see what's there).
        """
        location, account = self._location(request, pk)
        devices = ProgeoDevice.objects.using(location_db(location, account)).filter(location=location).order_by("id")
        return RequestSuccess({"devices": DeviceSerializer(devices, many=True).data})

    @require_module_permissions("module_notifications_enabled")
    @action(detail=True, url_path="timeline", methods=["GET"])
    def get_locations_timeline(self, request, pk=None, *args, **kwargs):
        """
        Benachrichtigungen (Ereignisverlauf): a chronological feed merging
        sent e-mails (EMail), SMS and messenger messages (OutboundMessage in
        "default", by location_id) and alarm lifecycle events
        (triggered/acknowledged/resolved) for this location. Optional ?days=
        (default 30, capped at 365). Returns {"events": [...]}, most recent
        first.

        Deliberately not included (no data exists for it): per-recipient
        delivery/read receipts (EMail.sent_to is one string for the whole
        send), SMS-reply acknowledgement.
        """
        location, account = self._location(request, pk)
        db_name = location_db(location, account)

        try:
            days = int(request.query_params.get("days", 30))
        except (TypeError, ValueError):
            days = 30
        days = max(1, min(days, 365))
        cutoff = timezone.now() - timedelta(days=days)

        emails = (
            EMail.objects.using(db_name)
            .filter(location=location, created__gte=cutoff)
            .order_by("-created")
        )
        sms = (
            OutboundMessage.objects.using("default")
            .filter(
                location_id=location.pk,
                channel__in=(OutboundMessage.Channel.SMS, OutboundMessage.Channel.MESSENGER),
                created__gte=cutoff,
            )
            .order_by("-created")
        )
        alarms = (
            ProgeoAlarm.objects.using(db_name)
            .filter(measurement__device__location=location)
            .filter(
                Q(triggered_at__gte=cutoff)
                | Q(evaluated_at__gte=cutoff)
                | Q(normalized_at__gte=cutoff)
            )
            .select_related("evaluated_by")
        )
        events = self._build_timeline_events(emails, alarms, cutoff, sms=sms)
        return RequestSuccess({"events": events})

    @staticmethod
    def _build_timeline_events(emails, alarms, cutoff, sms=()):
        """Pure merge/sort step of `timeline`, split out so it's testable
        without a request/account - takes already-queried emails/alarms/sms."""
        events = []

        for email in emails:
            events.append({
                "kind": "email",
                "at": email.created,
                "title": email.subject or None,
                "detail": email.sent_to,
                "success": email.sent,
                "error": email.error,
            })

        for message in sms:
            is_sms = message.channel == OutboundMessage.Channel.SMS
            sent = message.status == OutboundMessage.Status.SENT
            events.append({
                "kind": "sms" if is_sms else "messenger",
                "at": message.created,
                # The messenger service (signal/whatsapp/matrix).
                "title": None if is_sms else messenger_service(message.subject),
                "detail": message.recipient,
                "success": sent,
                # A bounced WhatsApp message: Meta's reason (helper/whatsapp_webhook.py).
                "error": None if sent else (message.error or message.bounce_reason or message.get_status_display()),
            })

        for episode in LocationViewSet._group_alarm_episodes(alarms):
            first, last = episode[0], episode[-1]
            if first.triggered_at and first.triggered_at >= cutoff:
                strongest = max(episode, key=lambda alarm: alarm.peak_value or 0)
                events.append({
                    "kind": "alarm_triggered",
                    "at": first.triggered_at,
                    "detail": first.sensor_id,
                    "severity": strongest.severity,
                    "max_value": strongest.peak_value,
                    # What the peak was judged against: shown as a ratio to it.
                    "threshold": strongest.threshold,
                    "occurrences": len(episode),
                })
            acknowledged = next((alarm for alarm in episode if alarm.evaluated_at), None)
            if acknowledged and acknowledged.evaluated_at >= cutoff:
                events.append({
                    "kind": "alarm_acknowledged",
                    "at": acknowledged.evaluated_at,
                    "detail": getattr(acknowledged.evaluated_by, "username", None),
                })
            # Only the episode's final alarm decides whether it is resolved -
            # an earlier alarm's normalized_at is followed by a re-trigger.
            if last.normalized_at and last.normalized_at >= cutoff:
                events.append({
                    "kind": "alarm_resolved",
                    "at": last.normalized_at,
                    "detail": None,
                })

        events.sort(key=lambda event: event["at"], reverse=True)
        return events

    @staticmethod
    def _group_alarm_episodes(alarms):
        """Group alarms per sensor into episodes of consecutive alarms whose
        re-trigger follows the previous normalization within
        ProgeoAlarm.EPISODE_GAP.
        Sensors hovering around the threshold otherwise produce dozens of
        near-identical triggered/resolved pairs per day."""
        alarms = list(alarms)
        episodes = []
        open_by_sensor = {}
        timed = sorted((alarm for alarm in alarms if alarm.triggered_at), key=lambda alarm: alarm.triggered_at)
        for alarm in timed:
            episode = open_by_sensor.get(alarm.sensor_id)
            previous = episode[-1] if episode else None
            if previous and (
                previous.normalized_at is None
                or alarm.triggered_at - previous.normalized_at <= ProgeoAlarm.EPISODE_GAP
            ):
                episode.append(alarm)
                continue
            episode = [alarm]
            episodes.append(episode)
            open_by_sensor[alarm.sensor_id] = episode
        episodes.extend([alarm] for alarm in alarms if not alarm.triggered_at)
        return episodes

    @require_module_permissions("module_locations_enabled")
    @action(detail=False, url_path="geo_export", methods=["GET"])
    def geo_export(self, request, *args, **kwargs):
        """Export the geo- and address data of every location of the current account.

        Returns JSON by default; pass `?output=csv` for a spreadsheet download.
        The exported rows can be sent back to geo_import to update locations.
        """
        accounts = self._resolve_request_accounts(request)
        if not accounts:
            return RequestFailed({"reason": "No account found"})

        rows = []
        for account in accounts:
            rows.extend(
                ProgeoLocation.objects.using(account_db(account))
                .filter(location_q(request.user, account))
                .order_by("id")
                .values(*LOCATION_GEO_CSV_FIELDS)
            )

        # Not "?format=": DRF reserves that for its renderer selection and
        # answers 404 for unknown formats before the view runs.
        if request.query_params.get("output", "").lower() == "csv":
            response = HttpResponse(content_type="text/csv")
            response["Content-Disposition"] = 'attachment; filename="locations-geo-address.csv"'
            writer = csv.DictWriter(response, fieldnames=LOCATION_GEO_CSV_FIELDS)
            writer.writeheader()
            for row in rows:
                writer.writerow({key: spreadsheet_safe(value) for key, value in row.items()})
            return response

        return RequestSuccess({"locations": rows, "count": len(rows)})

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    @action(detail=False, url_path="geo_import", methods=["POST"])
    def geo_import(self, request, *args, **kwargs):
        """Update the geo- and address data of existing locations.

        Accepts the payload produced by geo_export (a JSON list of location rows,
        or `{"locations": [...]}`). Locations are matched by `project_id` first,
        then by `id`. Only the geo/address fields that are present in a row are
        updated; `id` and `project_id` are never overwritten.

        Returns per-row results plus a summary of updated / not-found rows.
        """
        accounts = self._resolve_request_accounts(request)
        if not accounts:
            return RequestFailed({"reason": "No account found"})

        payload = request.data
        if isinstance(payload, dict):
            payload = payload.get("locations") or payload.get("items")
        if not isinstance(payload, list):
            return RequestFailed({"reason": "Expected a JSON list of location rows (see geo_export)"})

        # Load all locations of every account once and index them for matching,
        # keeping track of which account/db_name each location belongs to.
        by_project_id = {}
        by_id = {}
        for account in accounts:
            for loc in ProgeoLocation.objects.using(account_db(account)).filter(location_q(request.user, account)):
                if loc.project_id is not None:
                    by_project_id[loc.project_id] = (loc, account)
                by_id[loc.pk] = (loc, account)

        updated = []
        not_found = []
        skipped = []

        for index, row in enumerate(payload):
            if not isinstance(row, dict):
                skipped.append({"row": index, "reason": "row is not an object"})
                continue

            location = None
            account = None
            if row.get("project_id") is not None:
                match = by_project_id.get(row.get("project_id"))
                if match:
                    location, account = match
            if location is None and row.get("id") is not None:
                match = by_id.get(row.get("id"))
                if match:
                    location, account = match
            if location is None:
                not_found.append({"row": index, "id": row.get("id"), "project_id": row.get("project_id")})
                continue

            update_fields = []
            for field in LOCATION_GEO_FIELDS:
                if field not in row:
                    continue
                value = row[field]
                if value == "":
                    value = None

                if field in ("latitude", "longitude"):
                    try:
                        value = float(value) if value is not None else None
                    except (TypeError, ValueError):
                        skipped.append({"row": index, "id": location.pk, "field": field, "reason": "must be a number"})
                        break
                elif field == "alarm_threshold":
                    # NOT NULL column (default=100): skip instead of storing None.
                    if value is None:
                        continue
                    try:
                        value = int(value)
                    except (TypeError, ValueError):
                        skipped.append({"row": index, "id": location.pk, "field": field, "reason": "must be an integer"})
                        break

                setattr(location, field, value)
                update_fields.append(field)
            else:
                if update_fields:
                    location.save(using=account_db(account), update_fields=update_fields)
                    if "alarm_threshold" in update_fields:
                        device_thresholds.sync_location_on_commit(location, account_db(account), user=request.user)
                    updated.append({"row": index, "id": location.pk, "project_id": location.project_id, "fields": update_fields})
                else:
                    skipped.append({"row": index, "id": location.pk, "reason": "no geo/address fields to update"})

        return RequestSuccess({
            "updated": updated,
            "updated_count": len(updated),
            "not_found": not_found,
            "not_found_count": len(not_found),
            "skipped": skipped,
            "skipped_count": len(skipped),
            "total": len(payload),
        })

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    @action(detail=True, url_path="geocode", methods=["POST"])
    def geocode(self, request, pk=None, *args, **kwargs):
        """Look up latitude/longitude of the location's saved address
        (Nominatim, helper/legacy/geo.py) and store them. Existing
        coordinates are kept - this only fills in missing ones. Staff may
        send {"force": true} to look a set position up again (Objekt tab)."""
        location, account = self._location(request, pk)
        force = is_staff_admin(request.user) and request.data.get("force") in (True, "true", "1", 1)
        # 0/0 is the "unknown" of old imports - fill it in like a missing position.
        if not force and has_position(location.latitude, location.longitude):
            return RequestFailed({"reason": "The location already has coordinates"})
        if not (location.address or location.plz or location.city):
            return RequestFailed({"reason": "The location has no address"})

        latitude, longitude = GeoHelper(logger=dlog).fetch_lat_lon(
            location.project_id, location.address or "", location.plz or "", location.city or ""
        )
        if latitude is None or longitude is None:
            return RequestFailed({"reason": "No position found for the address"})
        location.latitude = latitude
        location.longitude = longitude
        location.save(using=account_db(account), update_fields=["latitude", "longitude"])
        return RequestSuccess({"latitude": latitude, "longitude": longitude})

    def perform_create(self, serializer):
        self._check_references(serializer)
        super().perform_create(serializer)

    def perform_update(self, serializer):
        self._check_references(serializer)
        instance = serializer.instance
        address_before = tuple(getattr(instance, field) for field in GEOCODE_ADDRESS_FIELDS)
        threshold_before = instance.alarm_threshold
        position_sent = "latitude" in serializer.validated_data or "longitude" in serializer.validated_data
        super().perform_update(serializer)
        instance = serializer.instance
        if instance.alarm_threshold != threshold_before:
            # The controllers that check thresholds themselves get the new one.
            device_thresholds.sync_location_on_commit(
                instance, instance._state.db or "default", user=self.request.user
            )
        self._geocode_status = None
        if not position_sent and tuple(getattr(instance, f) for f in GEOCODE_ADDRESS_FIELDS) != address_before:
            self._geocode_status = self._geocode_moved(instance)
        if split_enabled():
            # get_queryset carries no stats with the split on: without them the
            # answer would blank the Objekt tab's device/measurement figures.
            prepare_locations(
                [instance], getattr(self, "object_account", None) or self._primary_account(self.request),
                lageplans=False,
            )

    @staticmethod
    def _geocode_moved(location):
        """The address of `location` changed: look its position up again
        (Nominatim), so the map marker follows the address. A miss keeps the
        old position - the answer says so ("not_found"), the user can still
        correct the address. Returns "updated", "not_found", "no_address" or
        None (switched off: settings.GEOCODE_ON_SAVE)."""
        if not getattr(settings, "GEOCODE_ON_SAVE", True):
            return None
        if not (location.address or location.plz or location.city):
            return "no_address"
        latitude, longitude = GeoHelper(logger=dlog, timeout=GEOCODE_SAVE_TIMEOUT).fetch_lat_lon(
            location.project_id, location.address or "", location.plz or "", location.city or ""
        )
        if latitude is None or longitude is None:
            return "not_found"
        location.latitude = latitude
        location.longitude = longitude
        location.save(using=location._state.db, update_fields=["latitude", "longitude"])
        return "updated"

    def _check_references(self, serializer):
        """fields="__all__" accepts any account / parent location id: a
        customer may only create locations in an account they belong to,
        never move one to another account, and only nest it under a location
        they see."""
        from rest_framework.exceptions import PermissionDenied

        user = self.request.user
        if is_staff_admin(user):
            return
        data = serializer.validated_data
        instance = serializer.instance
        if instance is None or "account" in data:
            account = data.get("account")
            if account is None or not is_account_member(user, account):
                raise PermissionDenied("Account not accessible")
            if instance is not None and account.pk != instance.account_id:
                raise PermissionDenied("Locations can't be moved to another account")
        parent = data.get("parent_location")
        if parent is not None and not can_see_location(user, parent):
            raise PermissionDenied("Parent location not accessible")

    # destroy stays staff-only (ProgeoModalViewSet.STAFF_ONLY_ACTIONS).
    customer_actions = ("create", "update", "partial_update")

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    def create(self, request, *args, **kwargs):
        return super().create(request, *args, **kwargs)

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    def update(self, request, *args, **kwargs):
        self._geocode_status = None
        response = super().update(request, *args, **kwargs)
        # "updated" / "not_found" / "no_address": the address changed and its
        # position was looked up again (perform_update).
        if self._geocode_status and isinstance(getattr(response, "data", None), dict):
            response.data["geocode"] = self._geocode_status
        return response

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    def partial_update(self, request, *args, **kwargs):
        return super().partial_update(request, *args, **kwargs)

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    @action(detail=False, url_path="update", methods=["POST"])
    def update_alignment(self, request, *args, **kwargs):
        location_id = request.data.get("location_id")
        if not location_id:
            return RequestFailed({"reason": "Missing parameter: location_id"})

        location, account = self._location(request, project_id=location_id)
        db_name = location_db(location, account)

        try:
            offset_x = int(request.data.get("offset_x"))
            offset_y = int(request.data.get("offset_y"))
            scale_x = float(request.data.get("scale_x"))
            scale_y = float(request.data.get("scale_y"))
            flip_x = as_bool(request.data.get("flip_x", False))
            flip_y = as_bool(request.data.get("flip_y", False))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "Invalid alignment values"})

        if not -250 <= offset_x <= 250 or not -250 <= offset_y <= 250:
            return RequestFailed({"reason": "Offsets must be between -250 and 250"})
        if not 0.1 <= scale_x <= 5.0 or not 0.1 <= scale_y <= 5.0:
            return RequestFailed({"reason": "Scales must be between 0.1 and 5.0"})

        # The alignment belongs to the Lageplan image, not the location: the
        # one picked in the wizard (lageplan_id), else the active one.
        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))

        lageplan.offset_x = offset_x
        lageplan.offset_y = offset_y
        lageplan.scale_x = scale_x
        lageplan.scale_y = scale_y
        lageplan.flip_x = flip_x
        lageplan.flip_y = flip_y
        lageplan.save(using=db_name, update_fields=[
            "offset_x",
            "offset_y",
            "scale_x",
            "scale_y",
            "flip_x",
            "flip_y",
        ])
        # Automatic heat limitations follow the new alignment (helper/auto_heat_limits.py).
        from progeo.helper.auto_heat_limits import schedule_auto_heat_limitations

        schedule_auto_heat_limitations(db_name, lageplan.pk)

        return RequestSuccess({
            "location_id": location.project_id,
            "lageplan_id": lageplan.pk,
            "offset_x": offset_x,
            "offset_y": offset_y,
            "scale_x": scale_x,
            "scale_y": scale_y,
            "flip_x": flip_x,
            "flip_y": flip_y,
        })

    @require_module_permissions("module_locations_enabled", "module_locations_edit")
    @action(detail=False, url_path="update_scale", methods=["POST"])
    def update_scale(self, request, *args, **kwargs):
        """Metric scale of one of the location's Lageplans - `lageplan_id`,
        else the active one (see helper/plan_meters.py): reference_x/
        reference_y (image pixels) and meters_per_pixel. Only the fields sent
        are changed, so the reference point and the calibration can be set
        separately."""
        location_id = request.data.get("location_id")
        if not location_id:
            return RequestFailed({"reason": "Missing parameter: location_id"})

        location, account = self._location(request, project_id=location_id)
        db_name = location_db(location, account)

        values = {}
        try:
            for field in ("reference_x", "reference_y", "meters_per_pixel"):
                raw = request.data.get(field)
                if raw is not None and raw != "":
                    values[field] = float(raw)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "Invalid scale values"})
        if not values:
            return RequestFailed({"reason": "Nothing to update"})
        if not all(math.isfinite(value) for value in values.values()):
            return RequestFailed({"reason": "Invalid scale values"})
        if values.get("reference_x", 0) < 0 or values.get("reference_y", 0) < 0:
            return RequestFailed({"reason": "The reference point must lie on the Lageplan"})
        if "meters_per_pixel" in values and values["meters_per_pixel"] <= 0:
            return RequestFailed({"reason": "meters_per_pixel must be positive"})

        lageplan = target_lageplan(db_name, location, request.data.get("lageplan_id"))

        for field, value in values.items():
            setattr(lageplan, field, value)
        lageplan.save(using=db_name, update_fields=list(values))

        return RequestSuccess({
            "location_id": location.project_id,
            "lageplan_id": lageplan.pk,
            "reference_x": lageplan.reference_x,
            "reference_y": lageplan.reference_y,
            "meters_per_pixel": lageplan.meters_per_pixel,
        })

    @require_module_permissions("module_locations_enabled", "module_locations_delete")
    def destroy(self, request, *args, **kwargs):
        return super().destroy(request, *args, **kwargs)

    def get_queryset(self):
        # A single QuerySet can only target one database, so the standard
        # (paginated) list action operates on the user's primary account; use
        # /min and /details for the multi-account view. retrieve/update/destroy
        # find their location in any account (get_object).
        account = self._primary_account(self.request)
        if not account:
            return ProgeoLocation.objects.none()
        if split_enabled():
            # The measurements live in the project databases - list, details
            # and retrieve add the counts per database (prepare_locations).
            return ProgeoLocation.objects.using(account_db(account)).filter(
                location_q(self.request.user, account)
            ).order_by("id")

        # Annotate measurement availability so the frontend can color rows:
        # green = has measurements, gray = no measurements at all.
        return with_measurement_stats(
            ProgeoLocation.objects.using(account_db(account)).filter(location_q(self.request.user, account))
        ).order_by("id")

    # ------------------------------------------------------------------
    # Testleackage, CSV/PDF export, Verwaltung, Anlegen
    # ------------------------------------------------------------------

    @staticmethod
    def _notification_recipients(location, db_name):
        """Real ProgeoAccess-based recipients of a location, resolved to
        {user_id, name, mail, mobile, messenger, kanal} rows - shared by
        Testleackage and the PDF-Report email. `mail`/`mobile`/`messenger` are only populated when
        that channel is actually active for the row - see
        helper/notifications.py, which the alarm notifications share."""
        from progeo.helper.notifications import notification_recipients

        return notification_recipients(location, db_name)

    @require_staff_permissions()
    @action(detail=True, url_path="test_notification", methods=["GET", "POST"])
    def test_notification(self, request, pk=None, *args, **kwargs):
        """Testleackage (mockup: `showTest: admin`). GET previews the
        location's real recipients; POST sends a real test notification to
        each of them - email via send_template_mail (already logs an EMail
        row), SMS via Esendex (its first real caller in this codebase),
        messenger via helper/messenger.py - and reports per-recipient results instead of failing the whole
        request when one channel is unavailable/misconfigured. Goes out even while the location's
        notifications are disabled (bypass_location_switch): staff test before switching them on."""
        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        recipients = self._notification_recipients(location, db_name)

        if request.method == "GET":
            return RequestSuccess({"recipients": recipients})

        from progeo.helper import esendex, messenger
        from progeo.helper.emailhelper import send_template_mail
        from progeo.helper.esendex import EsendexError

        user = getattr(request, "user", None)
        context = {
            "project_nr": location.project_id,
            "project_name": location.name,
            "triggered_by": getattr(user, "username", "system"),
            "timestamp": timezone.now().strftime("%d.%m.%Y %H:%M"),
        }
        results = []
        for recipient in recipients:
            result = {"name": recipient["name"], "kanal": recipient["kanal"]}
            if recipient["mail"]:
                sent = send_template_mail(
                    [recipient["mail"]], "test_leakage", context,
                    location=location, db=db_name, category="test", bypass_location_switch=True,
                )
                result["email_ok"] = bool(sent)
            if recipient["mobile"]:
                try:
                    esendex.send_sms(
                        recipient["mobile"],
                        f"ProGeo Testleackage - Objekt {location.project_id or ''} {location.name or ''}",
                        location=location,
                        category="test",
                        bypass_location_switch=True,
                    )
                    result["sms_ok"] = True
                except EsendexError as exc:
                    result["sms_ok"] = False
                    result["sms_error"] = str(exc)
            if recipient["messenger"]:
                try:
                    messenger.send_message(
                        recipient["messenger"]["service"],
                        recipient["messenger"]["address"],
                        f"ProGeo Testleackage - Objekt {location.project_id or ''} {location.name or ''}",
                        location=location,
                        category="test",
                        bypass_location_switch=True,
                    )
                    result["messenger_ok"] = True
                except messenger.MessengerError as exc:
                    result["messenger_ok"] = False
                    result["messenger_error"] = str(exc)
            results.append(result)
        return RequestSuccess({"results": results})

    @staticmethod
    def _worst_open_severity(db_name, location_ids):
        """{location_id: severity} for every currently-open alarm (NEU/
        QUITTIERT) across `location_ids`, worst severity wins - the same
        rollup ProgeoAlarm.severity already computes per-alarm, aggregated
        per-location for the Verwaltung dashboard.

        Reads only the columns the severity needs: loading the alarms with
        select_related also pulled every measurement's eigen/wirk arrays and
        raw_data plus the device. The max_values history still has to be
        read (peak_value prefers it), so the result is cached briefly
        (OVERVIEW_SEVERITY_CACHE_SECONDS) - with the project databases split
        a visit asks every one of them."""
        if not location_ids:
            return {}
        ids = sorted(location_ids)
        key = "progeo:verwaltung-severity:{}:{}".format(
            db_name, hashlib.sha1(",".join(map(str, ids)).encode()).hexdigest()
        )
        cached = cache.get(key)
        if cached is not None:
            return cached
        order = {
            ProgeoAlarm.Severity.BEOBACHTEN: 0,
            ProgeoAlarm.Severity.ALARM: 1,
            ProgeoAlarm.Severity.KRITISCH: 2,
        }
        worst = {}
        rows = (
            ProgeoAlarm.objects.using(db_name)
            .filter(
                measurement__device__location_id__in=ids,
                status__in=[ProgeoAlarm.Status.NEU, ProgeoAlarm.Status.QUITTIERT],
            )
            .order_by()
            .values_list("measurement__device__location_id", "threshold", "max_value",
                         "sensor_max_values", "max_values")
        )
        for location_id, threshold, max_value, sensor_max_values, max_values in rows:
            severity = ProgeoAlarm(
                threshold=threshold, max_value=max_value,
                sensor_max_values=sensor_max_values, max_values=max_values,
            ).severity
            if location_id not in worst or order[severity] > order[worst[location_id]]:
                worst[location_id] = severity
        worst = {location_id: str(severity) for location_id, severity in worst.items()}
        cache.set(key, worst, OVERVIEW_SEVERITY_CACHE_SECONDS)
        return worst

    @require_staff_permissions()
    @action(detail=False, url_path="accounts", methods=["GET"])
    def accounts(self, request, *args, **kwargs):
        """Every Account, for the Anlegen account picker. Staff-only - a
        regular customer user has no reason to see other accounts' names.
        `?demo=0`: without the demo account (DemoDB - /staff/ never shows it)."""
        from progeo.helper.demo import DEMO_ACCOUNT_HASHES

        accounts = Account.objects.using("default").all().order_by("name")
        if request.query_params.get("demo") == "0":
            accounts = accounts.exclude(raw_hash__in=DEMO_ACCOUNT_HASHES)
        rows = [{"id": account.id, "name": account.name} for account in accounts]
        return RequestSuccess({"accounts": rows})

    # Projects the project search answers at most.
    PROJECT_SEARCH_LIMIT = 20

    @require_staff_permissions("module_admin_staff_enabled")
    @action(detail=False, url_path="project-search", methods=["GET"])
    def project_search(self, request, *args, **kwargs):
        """Staff: the projects matching `?q=` over every account (not only
        the staff member's - access requests are approved for any customer):
        a project number starting with q, or a name / city containing it.
        Without the demo account. One row per project number - its locations
        can repeat across accounts:
        {"projects": [{project_id, names, cities, accounts, locations}]},
        exact number first, at most PROJECT_SEARCH_LIMIT."""
        from progeo.helper.demo import DEMO_ACCOUNT_HASH

        query = (request.query_params.get("q") or "").strip()
        if not query:
            return RequestSuccess({"projects": []})
        match = Q(name__icontains=query) | Q(city__icontains=query)
        if query.isdigit():
            # The number's leading digits (Postgres compares the integer as text).
            match |= Q(project_id__startswith=query)

        projects = {}
        seen = set()
        for account in configured_accounts():
            if account.raw_hash == DEMO_ACCOUNT_HASH:
                continue
            config = connections.settings[account_db(account)]
            physical = (config.get("HOST"), config.get("PORT"), config.get("NAME"))
            rows = (
                ProgeoLocation.objects.using(account_db(account))
                .filter(account=account, project_id__isnull=False)
                .filter(match)
                .values_list("id", "project_id", "name", "city")
                .order_by("project_id")[: self.PROJECT_SEARCH_LIMIT * 3]
            )
            for location_id, project_id, name, city in rows:
                if (physical, location_id) in seen:
                    continue
                seen.add((physical, location_id))
                entry = projects.setdefault(project_id, {
                    "project_id": project_id, "names": [], "cities": [], "accounts": [], "locations": 0,
                })
                entry["locations"] += 1
                for key, value in (("names", name), ("cities", city), ("accounts", account.name)):
                    if value and value not in entry[key]:
                        entry[key].append(value)
        exact = int(query) if query.isdigit() else None
        ordered = sorted(projects.values(), key=lambda entry: (entry["project_id"] != exact, entry["project_id"]))
        return RequestSuccess({"projects": ordered[: self.PROJECT_SEARCH_LIMIT]})

    @require_staff_permissions()
    @action(detail=False, url_path="nr-check", methods=["GET"])
    def nr_check(self, request, *args, **kwargs):
        """Anlegen: is Objekt-Nr. `?nr=` still free? Staff-only - it names
        other customers' objects. Searches every account database once
        (aliases of one physical database count once).
        -> {"nr", "free", "used_by": [{id, name, account}], "suggestion"}:
        `suggestion` is the next number above the highest one in use.
        Without `nr` only the suggestion (free/used_by: null)."""
        raw = (request.query_params.get("nr") or "").strip()
        nr = None
        if raw:
            try:
                nr = int(raw)
            except ValueError:
                return RequestFailed({"reason": "nr must be an integer"})

        used_by, highest, seen = [], 0, set()
        # Account rows live in "default" - no join across databases.
        account_names = dict(Account.objects.using("default").values_list("id", "name"))
        for account in configured_accounts():
            config = connections.settings[account_db(account)]
            physical = (config.get("HOST"), config.get("PORT"), config.get("NAME"))
            if physical in seen:
                continue
            seen.add(physical)
            locations = ProgeoLocation.objects.using(account_db(account))
            highest = max(highest, locations.aggregate(top=Max("project_id"))["top"] or 0)
            if nr is not None:
                for location_id, name, account_id in locations.filter(project_id=nr).values_list(
                    "id", "name", "account_id"
                ):
                    used_by.append({"id": location_id, "name": name, "account": account_names.get(account_id)})
        return RequestSuccess({
            "nr": nr,
            "free": None if nr is None else not used_by,
            "used_by": None if nr is None else used_by,
            "suggestion": highest + 1,
        })

    # Verwaltung rows: more of the location's own columns, read by the same
    # query as the list (plz/address -> address line, project_type -> product).
    ADMIN_OVERVIEW_EXTRA_FIELDS = (
        "plz", "address", "project_type", "purgeable", "notifications_disabled", "readiness_score",
        "customer_project_nr",
    )

    @require_staff_permissions()
    @action(detail=False, url_path="admin_overview", methods=["GET"])
    def admin_overview(self, request, *args, **kwargs):
        """Verwaltung: cross-tenant dashboard for ProGeo staff - every
        location across every Account, not just the one the request happens
        to be bound to (see _resolve_request_accounts: for a staff SPA
        session that's always one fixed "controller account").

        Optional ?offset=&limit= return one chunk of the (stable) list, so
        the page can show the first rows at once and load the rest after:
        the alarm rollup - the expensive part - then covers only the chunk's
        locations. "count" is always the total, "next_offset" the start of
        the next chunk (null after the last). Without them: every row, and
        "kpis" over all of them (a chunked page sums the rows itself)."""
        try:
            offset = max(0, int(request.query_params.get("offset", 0)))
            limit = request.query_params.get("limit")
            limit = None if limit in (None, "") else max(1, min(int(limit), ADMIN_OVERVIEW_MAX_CHUNK))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "offset and limit must be integers"})

        accounts = sorted(configured_accounts(), key=lambda account: account.name or "")
        # One location query per account database (not one per account), and
        # only the columns of the list - location_db needs project_id.
        accounts_by_db = {}
        for account in accounts:
            accounts_by_db.setdefault(account_db(account), []).append(account)
        locations_by_account = {}
        for db_name, db_accounts in accounts_by_db.items():
            for location in (
                ProgeoLocation.objects.using(db_name)
                .filter(account_id__in=[account.id for account in db_accounts])
                .only("id", "account_id", "project_id", "name", "city", *self.ADMIN_OVERVIEW_EXTRA_FIELDS)
            ):
                locations_by_account.setdefault(location.account_id, []).append(location)

        ordered = [
            (location, account)
            for account in accounts
            for location in sorted(locations_by_account.get(account.id, []), key=lambda location: location.id)
        ]
        total = len(ordered)
        if limit is not None:
            ordered = ordered[offset:offset + limit]
        listed = []
        # Alarms live in each location's project database (location_db), not
        # the account's: pair every location pk with its database, so ids are
        # only looked up where they belong - one query per database.
        ids_by_db = {}
        for location, account in ordered:
            db_name = location_db(location, account)
            ids_by_db.setdefault(db_name, set()).add(location.id)
            listed.append((db_name, location, account))

        databases = list(ids_by_db)
        worst_by_db = dict(zip(databases, map_databases(
            lambda db_name: self._worst_open_severity(db_name, sorted(ids_by_db[db_name])), databases
        ), strict=False))

        rows = []
        for db_name, location, account in listed:
            rows.append({
                "id": location.id,
                "account_id": account.id,
                "nr": location.project_id,
                "name": location.name,
                "city": location.city,
                "owner": account.name,
                "status": worst_by_db[db_name].get(location.id) or "ok",
                # Columns of the same query (no extra lookups): address line,
                # product and the staff flags (purgeable = red stripes).
                **{field: getattr(location, field) for field in self.ADMIN_OVERVIEW_EXTRA_FIELDS},
            })

        kpis = {"ok": 0, "beobachten": 0, "alarm": 0, "kritisch": 0}
        for row in rows:
            kpis[row["status"]] = kpis.get(row["status"], 0) + 1

        next_offset = offset + limit if limit is not None and offset + limit < total else None
        return RequestSuccess({"objects": rows, "kpis": kpis, "count": total, "next_offset": next_offset})

    @staticmethod
    def _save_coordinate_upload(location, uploaded_file):
        """Coordinate-list files (CSV/XLSX) from Anlegen are stored on disk
        (same UPLOAD_DIR convention) but deliberately NOT auto-processed
        into ProgeoMeasurePoint rows - that stays parse_lageplan_labels.py's
        explicit, separate step, so this doesn't quietly expand its scope."""
        save_check_dir(settings.UPLOAD_DIR, "coordinates")
        suffix = os.path.splitext(uploaded_file.name)[1] or ".csv"
        filename = os.path.join(
            "coordinates", f"{location.id}_{int(time.time())}{suffix}"
        ).replace(os.sep, "/")
        fs = FileSystemStorage(location=settings.UPLOAD_DIR)
        return fs.save(filename, uploaded_file)

    @require_staff_permissions()
    @action(detail=False, url_path="create_object", methods=["POST"])
    def create_object(self, request, *args, **kwargs):
        """Anlegen: creates a new ProgeoLocation under a chosen existing
        Account (the account dropdown, per the user's own scoping decision -
        no new-account provisioning). Staff-only."""
        try:
            account_id = int(request.data.get("account_id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "account_id required"})
        account = Account.objects.using("default").filter(pk=account_id).first()
        if not account:
            return RequestFailed({"reason": "Account not found"})
        db_name = account_db(account)

        name = (request.data.get("name") or "").strip()
        if not name:
            return RequestFailed({"reason": "name required"})

        project_id = None
        project_id_raw = request.data.get("nr")
        if project_id_raw not in (None, ""):
            try:
                project_id = int(project_id_raw)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "nr must be an integer"})

        project_type = ProgeoLocation.PROJECT_TYPE_CHOICES.UNKNOWN
        project_type_raw = request.data.get("project_type")
        if project_type_raw not in (None, ""):
            try:
                project_type = int(project_type_raw)
            except (TypeError, ValueError):
                return RequestFailed({"reason": "project_type must be an integer"})

        def _clean(field):
            value = (request.data.get(field) or "").strip()
            return value or None

        from progeo.helper.phone_numbers import InvalidPhoneNumber, to_e164

        try:
            telefon = to_e164(_clean("telefon"))
        except InvalidPhoneNumber:
            return RequestFailed({"reason": "invalid phone number", "code": "phone_invalid"})

        location = ProgeoLocation.objects.using(db_name).create(
            account=account,
            name=name,
            project_id=project_id,
            project_type=project_type,
            airtable_url=_clean("airtable_url"),
            address=_clean("address"),
            plz=_clean("plz"),
            city=_clean("city"),
            country=_clean("country"),
            manager=_clean("manager"),
            mail=_clean("mail"),
            telefon=telefon,
        )

        lageplan_ids = [
            save_lageplan_upload(location, uploaded, uploaded.name, db=location_db(location, account)).id
            for uploaded in request.FILES.getlist("visualization_files")
        ]
        coordinate_files = [
            self._save_coordinate_upload(location, uploaded)
            for uploaded in request.FILES.getlist("coordinate_files")
        ]

        return RequestSuccess({
            "location": location_data(location, account, request),
            "lageplan_ids": lageplan_ids,
            "coordinate_files": coordinate_files,
        })
