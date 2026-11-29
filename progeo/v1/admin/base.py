"""Shared parts of the progeo admins: the multi-database ModelAdmin, column
mixins, the list of admins to register and the SystemConfig admin."""

from django.contrib import admin
from django.contrib.auth.models import Permission
from django.contrib.contenttypes.models import ContentType
from django.contrib.sessions.models import Session
from rest_framework_simplejwt.token_blacklist.models import (
    BlacklistedToken,
    OutstandingToken,
)

from progeo.helper.basics import elog, okaylog
from progeo.v1.admin_tools import (
    EstimatedCountPaginator,
    ViewOnlyAdminMixin,
    admin_db,
    admin_link,
    deleted_objects,
    device_label,
    location_label,
    pretty_json,
    related,
    shorten,
    user_label,
)
from progeo.v1.models import SystemConfig

# Registered with Django's plain ModelAdmin (progeo/admin.py).
models = [ContentType, Permission, Session, OutstandingToken, BlacklistedToken]

# The admins handle_register_custom registers (progeo/admin.py): every module
# of this package adds its own, progeo/werk/admin.py the factory's.
register_models = []


# ==============================================================================================


class MultiDBModelAdmin(admin.ModelAdmin):
    """ModelAdmin on the database of the request (request.using_db, set by
    progeo.middlewares.AdminGetParamMiddleware from the header dropdown).
    Never stored on the instance: one ModelAdmin serves every request.

    `list_prefetch_related`: the foreign keys the list columns show - read
    with one query per page instead of one per row. Prefetched rather than
    joined: a join drops the rows whose related row is missing (keys without
    a database constraint, e.g. alarm -> measurement), and the prefetch asks
    the database the rows came from."""
    empty_value_display = "-empty-"
    # Unfiltered lists of millions of measurements: no COUNT(*) per page.
    paginator = EstimatedCountPaginator
    show_full_result_count = False
    list_prefetch_related = ()

    _db = staticmethod(admin_db)

    def __init__(self, model, admin_site):
        # self.handle_register_django(models)
        super().__init__(model, admin_site)

    @staticmethod
    def handle_register_django(_models):
        for _model in _models:
            if not admin.site.is_registered(_model):
                #ilog(f"Register: {_model}", tag="[ADMIN]")
                admin.site.register(_model)
            # else:
            #     wlog("DJANGO", _model, admin.site.is_registered(_model), tag="[ADMIN]")

    @staticmethod
    def handle_register_custom(using_db):
        for data in register_models:
            _model = data.get("model")
            _admin = data.get("admin")

            if not admin.site.is_registered(_model):
                # ilog(f"Register: {_model}", tag="[ADMIN]")
                admin.site.register(_model, _admin)
            # else:
            #     wlog("CUSTOM", _model, admin.site.is_registered(_model), tag="[ADMIN]")

            # TODO not working properly yes... reloading urls is needed
            # if using_db == "default":
            #     if admin.site.is_registered(_model):
            #         ilog(f"UN-register: {_model}", tag="[ADMIN]")
            #         admin.site.unregister(_model)
            #     else:
            #         wlog("CUSTOM", _model, admin.site.is_registered(_model), tag="[ADMIN]")
            # else:
            #     if not admin.site.is_registered(_model):
            #         ilog(f"Register: {_model}", tag="[ADMIN]")
            #         admin.site.register(_model, _admin)
            #     else:
            #         wlog("CUSTOM", _model, admin.site.is_registered(_model), tag="[ADMIN]")

    def save_model(self, request, obj, form, change):
        okaylog(f"save_model | db={self._db(request)} | obj={obj}, change={change}", tag="[MultiDB]")
        obj.save(using=self._db(request))

    def delete_model(self, request, obj):
        okaylog(f"delete_model | db={self._db(request)} | obj={obj}", tag="[MultiDB]")
        obj.delete(using=self._db(request))

    def delete_queryset(self, request, queryset):
        queryset.using(self._db(request)).delete()

    def get_deleted_objects(self, objs, request):
        return deleted_objects(objs, request, self.admin_site, self._db(request))

    def get_queryset(self, request):
        db_name = self._db(request)
        try:
            qs = self.model.objects.using(db_name).all()
            if self.list_prefetch_related:
                qs = qs.prefetch_related(*self.list_prefetch_related)
            okaylog(f"get_queryset | db={db_name}, model={self.model}", tag="[MultiDB]")
            return qs
        except Exception as e:  # noqa: BLE001 - an unreachable database shows an empty list
            elog(f"get_queryset | db={db_name}, model={self.model}", e, tag="[MultiDB-Error]")
            return self.model.objects.none()

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        okaylog(f"formfield_for_foreignkey | db={self._db(request)} | db_field={db_field}, kwargs={kwargs}",
                tag="[MultiDB]")
        return super().formfield_for_foreignkey(db_field, request, using=self._db(request), **kwargs)

    def formfield_for_manytomany(self, db_field, request, **kwargs):
        okaylog(f"formfield_for_manytomany | db={self._db(request)} | db_field={db_field}, kwargs={kwargs}",
                tag="[MultiDB]")
        return super().formfield_for_manytomany(db_field, request, using=self._db(request), **kwargs)


class LocationColumnMixin:
    """A "Location" column of the rows' `location` - prefetch "location"."""

    @admin.display(description="Location", ordering="location__name")
    def location_display(self, obj):
        location = related(obj, "location")
        return admin_link(location, location_label(location)) if location else "-"


class DeviceColumnMixin:
    """A "Device" column of the rows' `device` - prefetch "device"."""

    @admin.display(description="Device", ordering="device_id")
    def device_display(self, obj):
        device = related(obj, "device")
        return admin_link(device, device_label(device)) if device else "-"


class AccountDBModelAdmin(MultiDBModelAdmin):
    """A model of the account database (default) with user/account foreign
    keys: joined only there - User and Account rows live in default, so a
    join in a project database would drop or blank them."""
    default_related = ()

    def get_queryset(self, request):
        queryset = super().get_queryset(request)
        if self.default_related and self._db(request) == "default":
            queryset = queryset.select_related(*self.default_related)
        return queryset


class UserColumnMixin:
    """A "User" column of the rows' `user` - list_select_related "user"."""

    @admin.display(description="User", ordering="user__username")
    def user_display(self, obj):
        return user_label(related(obj, "user"))


# Parts of a configuration key that mark a secret (SMTP password, messenger tokens).
SECRET_MARKERS = ("password", "secret", "token", "api_key", "apikey")


def _masked(value):
    """`value` with the secrets replaced by "••••" (also nested)."""
    if isinstance(value, dict):
        return {
            key: ("••••" if item and any(marker in str(key).lower() for marker in SECRET_MARKERS) else _masked(item))
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_masked(item) for item in value]
    return value


class SystemConfigAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Runtime configuration and state of the app (key -> JSON): edited in
    the portal ("Schnittstelle"), only viewed here - secrets masked."""
    list_display = ("key", "value_keys", "last_updated")
    search_fields = ("key",)
    fields = ("key", "value_masked", "last_fetched", "last_updated")
    readonly_fields = fields
    ordering = ("key",)

    @admin.display(description="Entries")
    def value_keys(self, obj):
        return shorten(", ".join(obj.value), 100) if isinstance(obj.value, dict) and obj.value else "-"

    @admin.display(description="Value (secrets masked)")
    def value_masked(self, obj):
        return pretty_json(_masked(obj.value))


# ==============================================================================================


register_models.extend([
    {"model": SystemConfig, "admin": SystemConfigAdmin, "custom": True},
])
