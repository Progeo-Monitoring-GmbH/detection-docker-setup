"""Admins of the backups, the MfS log and the GeobaseWEB request log."""

from django.contrib import admin

from progeo.v1.admin.base import AccountDBModelAdmin, register_models
from progeo.v1.admin_tools import ReadOnlyAdminMixin, ViewOnlyAdminMixin, pretty_json
from progeo.v1.models import Backup, GeobaseEvent, MfSLog


class BackupAdmin(admin.ModelAdmin):
    """Database dumps (BACKUP_DIR). Rows come from the backup task and
    sync_backups; deleting a row here leaves the file on disk (sync_backups
    lists it again)."""
    list_display = ("name", "account", "user", "size", "created_at", "is_compressed")
    list_filter = ("account",)
    search_fields = ("name", "user__username")
    list_select_related = ("account", "user")
    ordering = ("-pk",)
    fields = ("name", "account", "user", "size", "created_at", "is_compressed", "file_path")
    readonly_fields = fields

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    @admin.display(description="Size")
    def size(self, obj):
        return obj.get_size() or "missing on disk"

    @admin.display(description="Created")
    def created_at(self, obj):
        return obj.get_created_at()

    @admin.display(description="Compressed", boolean=True)
    def is_compressed(self, obj):
        return obj.is_compressed

    @admin.display(description="File")
    def file_path(self, obj):
        return obj.get_file_path()


class MfSLogAdmin(ReadOnlyAdminMixin, AccountDBModelAdmin):
    """Log of the requests that changed data (helper/mfs_log.create_MfS_log)."""
    list_display = ("created", "user", "account", "url", "data_keys")
    list_filter = (("created", admin.DateFieldListFilter), "account")
    search_fields = ("url", "user__username", "user__email")
    date_hierarchy = "created"
    ordering = ("-created", "-pk")
    default_related = ("user", "account")
    fields = ("created", "user", "account", "url", "data_pretty")
    readonly_fields = fields

    @admin.display(description="Data keys")
    def data_keys(self, obj):
        return ", ".join(obj.data) if isinstance(obj.data, dict) and obj.data else "-"

    @admin.display(description="Data")
    def data_pretty(self, obj):
        return pretty_json(obj.data)


class GeobaseEventAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """What the legacy GeobaseWEB endpoints received, one row per request
    (progeo/v1/legacy/geobase) - the PHP's log files. Lives in "default"."""
    list_display = ("created", "site", "station", "kind", "name", "remote_ip")
    list_filter = ("kind", "site", ("created", admin.DateFieldListFilter))
    search_fields = ("site", "station", "name", "remote_ip")
    date_hierarchy = "created"
    fields = ("created", "site", "station", "kind", "name", "remote_ip", "detail_pretty")
    readonly_fields = fields
    ordering = ("-created", "-pk")

    @admin.display(description="Detail")
    def detail_pretty(self, obj):
        return pretty_json(obj.detail)


# ==============================================================================================


register_models.extend([
    {"model": MfSLog, "admin": MfSLogAdmin, "custom": True},
    {"model": Backup, "admin": BackupAdmin, "custom": True},
    {"model": GeobaseEvent, "admin": GeobaseEventAdmin, "custom": True},
])
