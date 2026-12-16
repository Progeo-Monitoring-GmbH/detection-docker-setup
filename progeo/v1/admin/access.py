"""Admins of the access rules, the access index and the staff favorites."""

from django.contrib import admin

from progeo.v1.admin.base import (
    LocationColumnMixin,
    MultiDBModelAdmin,
    UserColumnMixin,
    register_models,
)
from progeo.v1.admin_tools import (
    BitmaskFilter,
    LocationTextFilter,
    ViewOnlyAdminMixin,
    related,
    user_label,
)
from progeo.v1.models import ProgeoAccess, ProgeoAccessIndex, ProgeoFavoriteLocation, ProgeoRecentLocation


class TransportFilter(BitmaskFilter):
    title = "transport"
    parameter_name = "transport_bit"
    field = "transport"
    options = (
        ("email", "E-Mail", ProgeoAccess.NotifiTrans.EMAIL | ProgeoAccess.NotifiTrans.EMAIL_AND_SMS),
        ("sms", "SMS", ProgeoAccess.NotifiTrans.SMS | ProgeoAccess.NotifiTrans.EMAIL_AND_SMS),
        ("messenger", "Messenger", ProgeoAccess.NotifiTrans.MESSENGER),
        ("silent", "Silent", 0),
    )


class NotificationTypeFilter(BitmaskFilter):
    title = "notifications"
    parameter_name = "type_bit"
    field = "type"
    options = (
        ("alarm", "Alarm", ProgeoAccess.NotifiTypes.ALARM),
        ("timeout", "Timeout (offline)", ProgeoAccess.NotifiTypes.TIMEOUT),
        ("news", "News", ProgeoAccess.NotifiTypes.NEWS),
        ("silent", "Silent", 0),
    )


class ProgeoAccessAdmin(LocationColumnMixin, MultiDBModelAdmin):
    """Notification and access rules of the users per location."""
    list_display = ("id", "user_display", "location_display", "transports", "types", "objektleitung", "site_photos")
    list_display_links = ("id", "user_display")
    list_filter = ("objektleitung", "site_photos", TransportFilter, NotificationTypeFilter, LocationTextFilter)
    search_fields = ("user__username", "user__email", "location__name", "location__project_id__exact")
    # str(access) - every row's checkbox label - includes str(location).
    list_prefetch_related = ("user", "location__child_locations")
    raw_id_fields = ("location", "user")
    readonly_fields = ("last_fetched", "last_updated")
    ordering = ("location__name", "user__username")

    @admin.display(description="User", ordering="user__username")
    def user_display(self, obj):
        return user_label(related(obj, "user"))

    @admin.display(description="Transport", ordering="transport")
    def transports(self, obj):
        return obj.return_active(obj.unpack_transport()) or "-"

    @admin.display(description="Notifications", ordering="type")
    def types(self, obj):
        return obj.return_active(obj.unpack_type()) or "-"


class ProgeoAccessIndexAdmin(ViewOnlyAdminMixin, UserColumnMixin, LocationColumnMixin, admin.ModelAdmin):
    """Which user holds access rows for which location (a candidate list,
    never a grant) - kept by the ProgeoAccess signals, rebuilt by
    `manage.py access_index --rebuild`."""
    list_display = ("user_display", "location_display")
    search_fields = ("user__username", "user__email", "location__name", "location__project_id__exact")
    list_select_related = ("user", "location")
    ordering = ("user__username", "location__name")


class ProgeoFavoriteLocationAdmin(admin.ModelAdmin):
    """Favorites bar of the staff users (kept in default with the locations)."""
    list_display = ("created", "user", "location_name", "project_id")
    list_display_links = ("created", "location_name")
    list_filter = (("user", admin.RelatedOnlyFieldListFilter), ("created", admin.DateFieldListFilter))
    search_fields = ("location__name", "=location__project_id", "user__username", "user__email")
    list_select_related = ("user", "location")
    raw_id_fields = ("user", "location")
    ordering = ("user__username", "created", "pk")

    @admin.display(description="Location", ordering="location__name")
    def location_name(self, obj):
        return obj.location.name or f"#{obj.location_id}"

    @admin.display(description="Project", ordering="location__project_id")
    def project_id(self, obj):
        return obj.location.project_id


class ProgeoRecentLocationAdmin(ProgeoFavoriteLocationAdmin):
    """The locations each user visited last (the quick filter next to the
    favorites bar) - kept by the frontend's visits, read-only here."""
    list_display = ("visited", "user", "location_name", "project_id")
    list_display_links = ("visited", "location_name")
    list_filter = (("user", admin.RelatedOnlyFieldListFilter), ("visited", admin.DateFieldListFilter))
    ordering = ("user__username", "-visited", "-pk")

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


# ==============================================================================================


register_models.extend([
    {"model": ProgeoAccess, "admin": ProgeoAccessAdmin, "custom": True},
    {"model": ProgeoAccessIndex, "admin": ProgeoAccessIndexAdmin, "custom": True},
    {"model": ProgeoFavoriteLocation, "admin": ProgeoFavoriteLocationAdmin, "custom": True},
    {"model": ProgeoRecentLocation, "admin": ProgeoRecentLocationAdmin, "custom": True},
])
