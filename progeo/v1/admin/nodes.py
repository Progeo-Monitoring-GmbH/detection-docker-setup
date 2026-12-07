"""Admin of the node servers of a root server (docs/specs/node_sync.md)."""

from django.contrib import admin
from django.utils import timezone

from progeo.v1.admin.base import register_models
from progeo.v1.admin_tools import ViewOnlyAdminMixin, badge, pretty_json
from progeo.v1.models import ProgeoNode


class ProgeoNodeAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Node servers that registered with this root (or may still do so).
    View only: a node is created, disabled and enabled with
    `manage.py node_servers`, which is also the only place its registration
    token is ever shown - the row keeps hashes, and those stay hidden here.
    Lives in "default"."""
    list_display = ("id", "label", "state", "account", "registered_at", "last_seen_at")
    list_filter = ("disabled",)
    search_fields = ("label", "uid", "account__name")
    list_select_related = ("account",)
    ordering = ("-created", "-pk")
    fields = (
        "label", "state", "account", "uid", "created", "registration_expires_at",
        "registered_at", "last_seen_at", "disabled", "shared_objects", "info_pretty",
    )
    readonly_fields = fields

    @admin.display(description="State")
    def state(self, obj):
        if obj.disabled:
            return badge("disabled", "bad")
        if obj.is_registered:
            return badge("registered", "ok")
        if obj.registration_expires_at and obj.registration_expires_at <= timezone.now():
            return badge("expired", "muted")
        return badge("pending", "warn")

    @admin.display(description="Shared objects")
    def shared_objects(self, obj):
        counts = {}
        for kind in obj.objects_shared.values_list("kind", flat=True):
            counts[kind] = counts.get(kind, 0) + 1
        return ", ".join(f"{count} {kind}" for kind, count in sorted(counts.items())) or "-"

    @admin.display(description="Info")
    def info_pretty(self, obj):
        return pretty_json(obj.info)


# ==============================================================================================

register_models.extend([
    {"model": ProgeoNode, "admin": ProgeoNodeAdmin, "custom": True},
])
