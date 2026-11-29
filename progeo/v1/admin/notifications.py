"""Admins of the mails, outbound messages, bounces and notification cases."""

from django.contrib import admin
from django.utils.html import format_html

from progeo.v1.admin.base import LocationColumnMixin, MultiDBModelAdmin, register_models
from progeo.v1.admin_tools import (
    LocationTextFilter,
    ReadOnlyAdminMixin,
    ReadOnlyInline,
    ViewOnlyAdminMixin,
    admin_link,
    badge,
    change_url,
    shorten,
)
from progeo.v1.models import (
    EMail,
    EmailSuppression,
    NotificationCase,
    NotificationCaseEvent,
    NotificationOptOut,
    NotificationToken,
    OutboundMessage,
    ProgeoLocation,
)


class EMailAdmin(ReadOnlyAdminMixin, LocationColumnMixin, MultiDBModelAdmin):
    """Log of the mails (one row per mail, de-duplicated by content) -
    OutboundMessage is the per-recipient log in "default"."""
    list_display = ("created", "sent", "withheld", "location_display", "sent_to_short", "subject", "error_short")
    list_filter = ("sent", "withheld", ("created", admin.DateFieldListFilter), LocationTextFilter)
    search_fields = ("sent_to", "subject", "message", "raw_hash")
    list_prefetch_related = ("location",)
    date_hierarchy = "created"
    fields = ("created", "sent", "withheld", "error", "location", "sent_to", "subject", "message", "files", "raw_hash")
    readonly_fields = fields
    ordering = ("-pk",)

    @admin.display(description="To")
    def sent_to_short(self, obj):
        return shorten(obj.sent_to, 60)

    @admin.display(description="Error")
    def error_short(self, obj):
        return shorten(obj.error) or "-"


class NotificationCaseEventInline(admin.TabularInline):
    """The protocol of a notification case - read-only."""
    model = NotificationCaseEvent
    extra = 0
    can_delete = False
    readonly_fields = ("created", "kind", "text", "data", "author_id")

    def has_add_permission(self, request, obj=None):
        return False


class NotificationTokenInline(ReadOnlyInline):
    """The acknowledge/unsubscribe links sent for the case (token hashes left out)."""
    model = NotificationToken
    fields = ("address", "user_id", "created", "expires_at", "acknowledged_at", "unsubscribed_at")
    readonly_fields = fields
    show_change_link = False


class NotificationCaseAdmin(admin.ModelAdmin):
    """Staged notifications (helper/notification_cases.py) - the staff page
    "Benachrichtigungen" is the main view, this one is for digging."""
    list_display = ("opened_at", "kind", "state", "project_id", "location_name", "stage", "next_contact_at",
                    "muted_until", "unreachable_since", "resolution")
    list_filter = ("kind", "state", "resolution", ("opened_at", admin.DateFieldListFilter))
    search_fields = ("location_name", "=project_id", "=location_id")
    date_hierarchy = "opened_at"
    inlines = [NotificationCaseEventInline, NotificationTokenInline]


class NotificationTokenAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Acknowledge/unsubscribe links of the notification mails - only the
    SHA-256 of a token is stored, it is left out here."""
    list_display = ("created", "case_link", "address", "user_id", "expires_at", "acknowledged_at", "unsubscribed_at")
    list_filter = (("acknowledged_at", admin.EmptyFieldListFilter), ("unsubscribed_at", admin.EmptyFieldListFilter))
    search_fields = ("address", "case__id__exact", "user_id__exact")
    list_select_related = ("case",)
    fields = ("case", "address", "user_id", "created", "expires_at", "acknowledged_at", "unsubscribed_at")
    readonly_fields = fields
    ordering = ("-pk",)

    @admin.display(description="Case", ordering="case_id")
    def case_link(self, obj):
        return admin_link(obj.case)


class NotificationOptOutAdmin(admin.ModelAdmin):
    list_display = ("created", "address", "location_id", "kind", "user_id", "via")
    list_filter = ("kind", "via")
    search_fields = ("address", "=location_id")


OUTBOUND_TONES = {
    OutboundMessage.Status.SENT: "ok",
    OutboundMessage.Status.WITHHELD: "muted",
    OutboundMessage.Status.REDIRECTED: "muted",
    OutboundMessage.Status.DRY_RUN: "muted",
    OutboundMessage.Status.RATE_LIMITED: "warn",
    OutboundMessage.Status.SUPPRESSED: "warn",
    OutboundMessage.Status.BLOCKED: "warn",
    OutboundMessage.Status.FAILED: "bad",
    OutboundMessage.Status.BOUNCED: "bad",
}


class OutboundMessageAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    """Every outbound mail/SMS/messenger message, one row per recipient
    (helper/outbound.py) - written by the app, only viewed here."""
    list_display = (
        "created", "channel", "status_badge", "recipient", "category", "subject_short", "location_link", "case_link",
        "error_short", "bounced_at",
    )
    list_filter = ("channel", "status", "category", ("created", admin.DateFieldListFilter))
    search_fields = (
        "recipient", "actual_recipient", "subject", "message_id", "location_id__exact", "case_id__exact",
    )
    date_hierarchy = "created"
    ordering = ("-created", "-pk")

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), OUTBOUND_TONES.get(obj.status))

    @admin.display(description="Subject")
    def subject_short(self, obj):
        return shorten(obj.subject, 60) or "-"

    @admin.display(description="Location", ordering="location_id")
    def location_link(self, obj):
        url = change_url(ProgeoLocation, obj.location_id) if obj.location_id else None
        return format_html('<a href="{}">{}</a>', url, obj.location_id) if url else "-"

    @admin.display(description="Case", ordering="case_id")
    def case_link(self, obj):
        url = change_url(NotificationCase, obj.case_id) if obj.case_id else None
        return format_html('<a href="{}">#{}</a>', url, obj.case_id) if url else "-"

    @admin.display(description="Error")
    def error_short(self, obj):
        return shorten(obj.error) or "-"


class EmailSuppressionAdmin(admin.ModelAdmin):
    """Addresses that bounced (helper/bounces.py): nothing is sent to an
    active one. Delete the row to lift the suppression."""
    list_display = ("address", "active", "hard", "soft_bounces", "last_bounce_at", "created", "reason_short")
    list_filter = ("active", "hard", ("last_bounce_at", admin.DateFieldListFilter))
    search_fields = ("address", "reason")
    ordering = ("-created", "-pk")

    @admin.display(description="Reason")
    def reason_short(self, obj):
        return shorten(obj.reason) or "-"


# ==============================================================================================


register_models.extend([
    {"model": EMail, "admin": EMailAdmin, "custom": True},
    {"model": OutboundMessage, "admin": OutboundMessageAdmin, "custom": True},
    {"model": EmailSuppression, "admin": EmailSuppressionAdmin, "custom": True},
    {"model": NotificationCase, "admin": NotificationCaseAdmin, "custom": True},
    {"model": NotificationToken, "admin": NotificationTokenAdmin, "custom": True},
    {"model": NotificationOptOut, "admin": NotificationOptOutAdmin, "custom": True},
])
