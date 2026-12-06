"""Serializers of the locations and Lageplans, and the helpers that prepare
many locations for them (prefetches, measurement stats per project database)."""

import posixpath

from django.db.models import (
    Count,
    IntegerField,
    Max,
    Min,
    OuterRef,
    Prefetch,
    Subquery,
    prefetch_related_objects,
)
from django.db.models.functions import Coalesce
from rest_framework import serializers

from progeo.v1.models import (
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurement,
)
from progeo.v1.serializers.base import ProgeoBaseSerializer

LAGEPLAN_ORDER = ProgeoLageplan.ORDER


def _is_prefetched(obj, relation):
    return relation in getattr(obj, "_prefetched_objects_cache", {})


def _lageplans_db(location):
    """Project database to read the Lageplans of an unprefetched `location`
    from - None: through its relation (split off, or the location itself
    comes from a project database or the demo database, see the routers)."""
    from django.conf import settings

    from progeo.helper.project_dbs import is_project_alias, project_db_for, split_enabled

    db = location._state.db
    if not split_enabled() or is_project_alias(db) or db == getattr(settings, "DEMO_DATABASE", None):
        return None
    return project_db_for(location)


def location_prefetches(db_name, lageplans=True):
    """Prefetches for serializing many locations with LocationSerializer -
    otherwise child_location_ids and lageplans cost queries per location."""
    prefetches = [
        Prefetch("child_locations", queryset=ProgeoLocation.objects.using(db_name).only("id", "parent_location_id").order_by("id")),
    ]
    if lageplans:
        prefetches.append(
            Prefetch("lageplans", queryset=ProgeoLageplan.objects.using(db_name).order_by(*LAGEPLAN_ORDER))
        )
    return prefetches


def _location_measurements():
    """The measurements of the outer query's location, grouped by it."""
    return ProgeoMeasurement.objects.filter(device__location=OuterRef("pk")).order_by().values("device__location")


def _measurement_count():
    """Number of measurements of the outer query's location (0 without any).
    COUNT(*) instead of COUNT(id): needs no heap columns, so Postgres can
    answer it from the device_id index alone - still one index entry per
    measurement, i.e. seconds for the big projects."""
    return Coalesce(
        Subquery(_location_measurements().annotate(count=Count("*")).values("count")[:1], output_field=IntegerField()),
        0,
    )


# measurement_count of prepare_locations is cached this long: counting reads
# one index entry per measurement - 7.8s p95 for /v1/location/details/ on the
# big projects, every time the locations table showed them. The frontend only
# uses it as "details loaded"; an hour behind is fine.
MEASUREMENT_COUNT_TIMEOUT = 60 * 60


def _measurement_count_key(db_name, pk):
    return f"location-measurement-count:{db_name}:{pk}"


def cached_measurement_counts(db_name, pks):
    """{location pk: number of its measurements in `db_name`} - from the cache,
    the missing ones counted in one query (correlated subqueries, see
    with_measurement_stats) and cached for MEASUREMENT_COUNT_TIMEOUT."""
    from progeo.helper.safe_cache import cache_get_many, cache_set_many

    keys = {pk: _measurement_count_key(db_name, pk) for pk in pks}
    cached = cache_get_many(keys.values())
    counts = {pk: cached[key] for pk, key in keys.items() if key in cached}
    missing = [pk for pk in keys if pk not in counts]
    if missing:
        fresh = dict(
            ProgeoLocation.objects.using(db_name).filter(pk__in=missing)
            .annotate(measurement_count=_measurement_count())
            .values_list("pk", "measurement_count")
        )
        # A location without a mirror there has no devices there: 0.
        fresh = {pk: fresh.get(pk, 0) for pk in missing}
        cache_set_many({keys[pk]: count for pk, count in fresh.items()}, MEASUREMENT_COUNT_TIMEOUT)
        counts.update(fresh)
    return counts


def with_measurement_stats(locations):
    """`locations` annotated with measurement_count and last_measurement_at,
    computed in the database the queryset reads (each project database holds
    a mirror of its locations).
    Correlated subqueries instead of JOIN + GROUP BY: the join fans out to
    every measurement row of every location before aggregating (and
    COUNT(DISTINCT) then sorts all of them), which takes tens of seconds on
    large measurement tables."""
    location_measurements = _location_measurements()
    # Newest measurement = highest pk (ids are chronological). Deliberately
    # MAX(id) grouped by location, not ORDER BY id DESC LIMIT 1: for the
    # latter Postgres walks the whole measurement pkey backwards until it
    # hits one of the location's devices - the entire table for locations
    # without recent measurements.
    newest_measurement_id = Subquery(
        location_measurements.annotate(newest=Max("pk")).values("newest")[:1],
        output_field=IntegerField(),
    )
    # The Objekt tab's "Anzahl Messeinheiten" - LocationSerializer.device_count
    # is read-only and was never annotated, so it always came out empty.
    device_count = Subquery(
        ProgeoDevice.objects.filter(location=OuterRef("pk"))
        .order_by()
        .values("location")
        .annotate(count=Count("*"))
        .values("count")[:1],
        output_field=IntegerField(),
    )
    return (
        locations.annotate(measurement_count=_measurement_count(), device_count=Coalesce(device_count, 0))
        # alias, not annotate: only used inside last_measurement_at, so it
        # isn't selected (and computed) a second time.
        .alias(newest_measurement_id=newest_measurement_id)
        .annotate(
            last_measurement_at=Subquery(
                ProgeoMeasurement.objects.filter(pk=OuterRef("newest_measurement_id")).values("last_fetched")[:1]
            ),
        )
    )


def first_measurement_at(location, db_name):
    """When `location` went online - the Objekt tab's "Online seit": the time
    of its first measurement in `db_name` (its project database), archived
    test measurements from before the installation left out. Only for a
    single location (detail view), never per row of a list.
    Lowest pk = oldest (ids are chronological). MIN(id) grouped by location,
    not ORDER BY id LIMIT 1, for the reason given in with_measurement_stats."""
    first_id = (
        ProgeoMeasurement.objects.using(db_name)
        .filter(device__location_id=location.pk, archived=False)
        .order_by()
        .values("device__location")
        .annotate(first=Min("pk"))
        .values_list("first", flat=True)
        .first()
    )
    if first_id is None:
        return None
    return ProgeoMeasurement.objects.using(db_name).filter(pk=first_id).values_list("last_fetched", flat=True).first()


def prepare_locations(locations, account=None, lageplans=True, stats=True):
    """Locations ready for LocationSerializer when their project rows live in
    different databases (PROJECT_DB_SPLIT): child locations from the
    locations' own database, lageplans and the measurement stats
    (measurement_count, device_count, last_measurement_at - with the split off,
    get_queryset annotates them in SQL instead) from each project database,
    one query each per database. Returns the locations as a list."""
    from progeo.helper.project_dbs import locations_by_db, map_databases

    locations = list(locations)
    if not locations:
        return locations
    shared_db = locations[0]._state.db or "default"
    prefetch_related_objects(locations, Prefetch(
        "child_locations",
        queryset=ProgeoLocation.objects.using(shared_db).only("id", "parent_location_id").order_by("id"),
    ))
    groups = locations_by_db(locations, account)

    def prepare(db_name):
        group = groups[db_name]
        if lageplans:
            prefetch_related_objects(group, Prefetch(
                "lageplans", queryset=ProgeoLageplan.objects.using(db_name).order_by(*LAGEPLAN_ORDER)
            ))
        if stats:
            # One query per database for devices and newest measurement (the
            # map's cheap per-device index lookups, _device_activity); the
            # count only for locations not in the cache. A location without a
            # mirror has no devices in that database (the foreign key needs
            # it) - nothing to count.
            activity = _device_activity(db_name, group)
            counts = cached_measurement_counts(db_name, [location.pk for location in group])
            for location in group:
                location.device_count, location.last_measurement_at = activity.get(location.pk, (0, None))
                location.measurement_count = counts.get(location.pk, 0)

    # Up to ~1000 project databases per list: in parallel, never all open at once.
    map_databases(prepare, groups)
    return locations


def location_activity(groups):
    """{location pk: (device count, last measurement time)} of `groups`
    ({database: [locations]}, locations_by_db) for the location map - far
    cheaper than prepare_locations (no measurement count, no lageplans): per
    database one query over the locations' devices, each asking for its
    newest measurement only. In the project databases that is
    max(last_fetched) on the (device_id, last_fetched) index; "default" has
    no such index - there the newest id (ids are chronological). The
    databases in parallel (map_databases); the map asks for a slice of them
    per request (LocationViewSet.map_locations)."""
    from progeo.helper.project_dbs import map_databases

    if not groups:
        return {}

    merged = {}
    for part in map_databases(lambda db_name: _device_activity(db_name, groups[db_name]), groups):
        merged.update(part)
    return merged


def _device_activity(db_name, locations):
    """{location pk: (device count, last measurement time)} of `locations` in
    `db_name` - one query, see location_activity."""
    from progeo.helper.project_dbs import split_enabled

    devices = ProgeoDevice.objects.using(db_name).filter(location_id__in=[loc.pk for loc in locations])
    measurements = ProgeoMeasurement.objects.using(db_name).filter(device=OuterRef("pk")).order_by().values("device")
    if split_enabled() and db_name != "default":
        devices = devices.annotate(newest=Subquery(measurements.annotate(m=Max("last_fetched")).values("m")[:1]))
    else:
        devices = devices.alias(
            newest_id=Subquery(measurements.annotate(m=Max("pk")).values("m")[:1], output_field=IntegerField())
        ).annotate(newest=Subquery(
            ProgeoMeasurement.objects.using(db_name).filter(pk=OuterRef("newest_id")).values("last_fetched")[:1]
        ))
    result = {}
    for location_id, last in devices.values_list("location_id", "newest"):
        count, latest = result.get(location_id, (0, None))
        result[location_id] = (count + 1, max(filter(None, (latest, last)), default=None))
    return result


class ProgeoLocationMinSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    id = serializers.IntegerField(read_only=True)
    name = serializers.CharField(read_only=True)

    class Meta:
        model = ProgeoLocation
        fields = ["project_id", "id", "clazz", "name", "city", "plz", "address", "country", "manager", "telefon", "mail", "project_type"]

    @staticmethod
    def get_clazz_name(_):
        return "ProgeoLocation"

class LocationSerializer(ProgeoBaseSerializer):
    clazz = serializers.SerializerMethodField("get_clazz_name")
    device_count = serializers.IntegerField(read_only=True)
    # ISO with offset (format=None), not the project-wide pretty format: the
    # frontend shows these relative ("15 min ago") and the pretty string has
    # no timezone - the browser read it as its own local time.
    last_measurement_at = serializers.DateTimeField(format=None, read_only=True)
    # Only set by the detail view (first_measurement_at) - lists leave it out.
    first_measurement_at = serializers.DateTimeField(format=None, read_only=True)
    measurement_count = serializers.IntegerField(read_only=True)
    lageplans = serializers.SerializerMethodField("get_lageplans")
    child_location_ids = serializers.SerializerMethodField("get_child_location_ids")
    # Only the detail view knows it (LocationViewSet.retrieve): whether
    # /project/<project_id>/ opens this location - else the portal keeps the
    # pk URL. None in lists.
    project_main = serializers.SerializerMethodField("get_project_main")
    # Only the detail view: the device kinds present ("leak", "climate" -
    # helper/device_kinds.py), the tabs of the status and analysis pages.
    device_kinds = serializers.SerializerMethodField("get_device_kinds")

    class Meta:
        model = ProgeoLocation
        # The readiness checklist is staff-only: /v1/location/<pk>/readiness/.
        exclude = ("readiness_score", "readiness_checks", "readiness_at")
        # Staff only: /v1/notification-location/<pk>/toggle/ and /v1/location/<pk>/purgeable/.
        # Staff and customer admins: /v1/location/<pk>/customer-project-nr/.
        read_only_fields = ("notifications_disabled", "purgeable", "customer_project_nr")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # context={"skip_lageplans": True} drops the field entirely, so its
        # per-location queries don't run (e.g. the locations overview table).
        if self.context.get("skip_lageplans"):
            self.fields.pop("lageplans", None)
        # The customer's project number: staff and customer admins see it
        # (written via /v1/location/<pk>/customer-project-nr/). Without a
        # request in the context it is left out.
        from progeo.helper.account_members import sees_customer_project_nr

        request = self.context.get("request")
        if not sees_customer_project_nr(getattr(request, "user", None)):
            self.fields.pop("customer_project_nr", None)

    @staticmethod
    def get_project_main(obj):
        return getattr(obj, "project_main", None)

    @staticmethod
    def get_device_kinds(obj):
        return getattr(obj, "device_kinds", None)

    # Only the detail view computes them (LocationViewSet.retrieve).
    DETAIL_ONLY = ("device_kinds", "project_main")

    def to_representation(self, instance):
        data = super().to_representation(instance)
        # Not computed (lists, a save answer): left out - a null would
        # overwrite what the portal loaded (the Objekt tab merges a save
        # answer into it): the tabs would vanish, /project/<nr>/ links break.
        for field in self.DETAIL_ONLY:
            if not hasattr(instance, field):
                data.pop(field, None)
        return data

    def update(self, instance, validated_data):
        # The project id is set when the location is created and names its
        # project database - an edit must never move the location elsewhere.
        validated_data.pop("project_id", None)
        # The product (smartex dm, mx-PEEL, ...) decides how the location is
        # shown and checked: staff and superusers change it. The Objekt tab
        # sends the current one along with every save - unchanged, it's no change.
        if "project_type" in validated_data and validated_data["project_type"] == instance.project_type:
            validated_data.pop("project_type")
        if "project_type" in validated_data:
            request = self.context.get("request")
            user = getattr(request, "user", None)
            if not (getattr(user, "is_staff", False) or getattr(user, "is_superuser", False)):
                from rest_framework.exceptions import PermissionDenied

                raise PermissionDenied("Only ProGeo staff change the product")
        return super().update(instance, validated_data)

    def validate_telefon(self, value):
        """The object contact's phone number as E.164 (PhoneInput); an
        unchanged legacy value stays as it is."""
        from progeo.helper.phone_numbers import InvalidPhoneNumber, clean_phone

        try:
            return clean_phone(value, getattr(self.instance, "telefon", None))
        except InvalidPhoneNumber as exc:
            raise serializers.ValidationError("invalid phone number", code="phone_invalid") from exc

    @staticmethod
    def get_clazz_name(_):
        return "ProgeoLocation"

    @staticmethod
    def get_lageplans(obj):
        """
        Returns the serialized list of all lageplans of this location
        (ProgeoLageplanSerializer) - file URL plus transformation data, so the
        heatmap can offer a plan switcher when several lageplans exist.
        """
        try:
            # Active and newest first - the plan /v1/location/update/ stores
            # the alignment on, so every view shows that one by default.
            # Batch callers prefetch them in that order (location_prefetches).
            if _is_prefetched(obj, "lageplans"):
                lageplans = obj.lageplans.all()
            elif plans_db := _lageplans_db(obj):
                # A location of "default" (create/update - DRF's update drops
                # the prefetch cache): the router would read its plans from
                # "default" too, but they live in its project database.
                lageplans = (ProgeoLageplan.objects.using(plans_db)
                             .filter(location_id=obj.pk).order_by(*LAGEPLAN_ORDER))
            else:
                lageplans = obj.lageplans.order_by(*LAGEPLAN_ORDER)
            data = ProgeoLageplanSerializer(lageplans, many=True).data
            return data if data else None
        except Exception as exc:  # noqa: BLE001 - a broken Lageplan must not break the location
            # ...but must not vanish without a trace either: the location
            # then simply shows no plan.
            from progeo.helper.basics import elog

            elog(f"Lageplans of location {obj.pk} could not be serialized: {exc!r}", tag="[LAGEPLAN]")
            return None

    @staticmethod
    def get_child_location_ids(obj):
        """Returns IDs of child locations in the hierarchy."""
        if _is_prefetched(obj, "child_locations"):
            ids = [child.id for child in obj.child_locations.all()]
        else:
            ids = list(obj.child_locations.values_list("id", flat=True))
        return ids or None


class ProgeoLageplanSerializer(ProgeoBaseSerializer):
    """Serializer for ProgeoLageplan model with file URL handling."""
    clazz = serializers.SerializerMethodField("get_clazz_name")
    url = serializers.SerializerMethodField("get_lageplan_url")
    location_id = serializers.IntegerField(source="location.id", read_only=True)
    location_name = serializers.CharField(source="location.name", read_only=True)

    class Meta:
        model = ProgeoLageplan
        fields = [
            "id",
            "clazz",
            "location_id",
            "location_name",
            "name",
            "url",
            "offset_x",
            "offset_y",
            "scale_x",
            "scale_y",
            "flip_x",
            "flip_y",
            "offset_latitude",
            "offset_longitude",
            "reference_x",
            "reference_y",
            "meters_per_pixel",
            "heat_limitations",
            "heat_sigma",
            "heat_exponent",
            "is_active",
            "last_fetched",
            "last_updated",
        ]

    @staticmethod
    def get_clazz_name(_):
        return "ProgeoLageplan"

    @staticmethod
    def get_lageplan_url(obj):
        """Returns the media URL for the lageplan file."""
        if obj.lageplan and hasattr(obj.lageplan, "name"):
            return posixpath.join("media", "uploads", obj.lageplan.name)
        return None


class MinimalLocationSerializer(ProgeoBaseSerializer):
    class Meta:
        model = ProgeoLocation
        fields = ["id", "project_id"]
