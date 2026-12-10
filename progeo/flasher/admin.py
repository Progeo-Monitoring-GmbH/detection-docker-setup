"""Admins of the LUA Flasher module (docs/specs/lua_flasher.md) - loaded only with
the app installed (settings.FLASHER_ENABLED).

The pages never show a secret: a credentials version lists when, who and
which fields changed; a profile version its metadata. The values only on an
explicit click (a button, then POST), each written to the audit log
(FlasherAudit), for who holds the permission (superusers pass):
credentials and backups module_routers_credentials, profiles
module_flasher_enabled. Nothing here changes a stored secret."""

import json

from django.contrib import admin
from django.core.exceptions import PermissionDenied
from django.db.models import Case, IntegerField, Value, When
from django.http import Http404, HttpResponse
from django.shortcuts import get_object_or_404
from django.template.response import TemplateResponse
from django.urls import path, reverse
from django.utils.html import format_html

from progeo.decorator import holds_permission
from progeo.flasher import crypto, report_html
from progeo.flasher.common import DB, audit
from progeo.flasher.models import (
    FlasherAssignment,
    FlasherAudit,
    FlasherPhoto,
    FlasherProfile,
    FlasherProfileVersion,
    RouterBackup,
    RouterCredentials,
    RouterRecord,
    RouterReport,
)
from progeo.flasher.reports import RATING_RANK
from progeo.v1.admin import register_models
from progeo.v1.admin_tools import ReadOnlyAdminMixin, ReadOnlyInline, ViewOnlyAdminMixin, pretty_json

CREDENTIALS_PERMISSION = "module_routers_credentials"
PROFILE_PERMISSION = "module_flasher_enabled"
UNREADABLE = "Nicht entschlüsselbar mit dem aktuellen Schlüssel (FLASHER_ENCRYPTION_KEY / SECRET_KEY geändert?)."


def _require(request, code):
    if not holds_permission(request.user, code):
        raise PermissionDenied


def _reveal_page(request, model_admin, *, subject, warning, button, back_url, back_label, reveal):
    """GET: a button. POST: `reveal()` (logs the click itself) - the values."""
    values = None
    if request.method == "POST":
        try:
            values = reveal()
        except crypto.Unreadable:
            values = UNREADABLE
    context = {
        **model_admin.admin_site.each_context(request),
        "title": subject, "subject": subject, "warning": warning, "button": button,
        "back_url": back_url, "back_label": back_label, "values": values,
    }
    return TemplateResponse(request, "flasher/admin_reveal.html", context)


# ============================================================================== routers


class CredentialsInline(ReadOnlyInline):
    model = RouterCredentials
    fields = ("version", "created_at", "created_by", "changed_fields", "values")
    readonly_fields = fields
    ordering = ("-version",)
    show_change_link = False

    @admin.display(description="Werte")
    def values(self, obj):
        url = reverse("admin:flasher_routerrecord_credentials", args=[obj.router_id, obj.version])
        return format_html('<a href="{}">anzeigen (wird protokolliert)</a>', url)


def _rank(field):
    """A quality or rating column as number (excellent 4 ... none 0, unknown -1) - to sort by."""
    return Case(*[When(**{field: value}, then=Value(rank)) for value, rank in RATING_RANK.items()],
                default=Value(-1), output_field=IntegerField())


class ReportColumns:
    """The columns of a report read from it (reports.extract) - list and inline."""

    @admin.display(description="Mobilfunk", ordering="mobile_rank")
    def mobile(self, obj):
        return report_html.badge(obj.mobile_quality)

    @admin.display(description="RSRP", ordering="mobile_rsrp")
    def rsrp(self, obj):
        return report_html.num(obj.mobile_rsrp, 0, "dBm")

    @admin.display(description="SINR", ordering="mobile_sinr")
    def sinr(self, obj):
        return report_html.num(obj.mobile_sinr, 0, "dB")

    @admin.display(description="WLAN", ordering="wifi_rank")
    def wifi(self, obj):
        return report_html.badge(obj.wifi_rating)

    @admin.display(description="RSSI Median", ordering="wifi_rssi_median_dbm")
    def rssi(self, obj):
        return report_html.num(obj.wifi_rssi_median_dbm, 0, "dBm")

    @admin.display(description="Verlust", ordering="wifi_loss_pct")
    def loss(self, obj):
        return report_html.num(obj.wifi_loss_pct, 2, "%")

    @admin.display(description="RTT p95", ordering="wifi_rtt_p95_ms")
    def rtt_p95(self, obj):
        return report_html.num(obj.wifi_rtt_p95_ms, 1, "ms")


class ReportInline(ReportColumns, ReadOnlyInline):
    model = RouterReport
    fields = ("created", "received_at", "received_by", "firmware", "mobile", "rsrp", "sinr", "wifi", "rssi", "loss",
              "rtt_p95", "steps")
    readonly_fields = fields
    ordering = ("-created",)

    @admin.display(description="Schritte")
    def steps(self, obj):
        steps = (obj.data or {}).get("steps_done")
        return ", ".join(str(step) for step in steps) if isinstance(steps, list) else report_html.plain(steps)


class BackupInline(ReadOnlyInline):
    model = RouterBackup
    fields = ("created", "file_name", "size", "received_by", "download")
    readonly_fields = fields
    ordering = ("-created",)
    show_change_link = False

    @admin.display(description="Datei")
    def download(self, obj):
        url = reverse("admin:flasher_routerrecord_backup", args=[obj.router_id, obj.pk])
        return format_html('<a href="{}">herunterladen (wird protokolliert)</a>', url)


def _photo_thumbnail(obj, height):
    """The photo itself (served by /media/ - staff only), linked to full size."""
    if not obj.image:
        return "-"
    return format_html('<a href="{}" target="_blank" rel="noopener"><img src="{}" alt="" loading="lazy" '
                       'style="max-height:{}px;max-width:{}px;border-radius:4px"></a>',
                       obj.image.url, obj.image.url, height, height * 2)


class PhotoInline(ReadOnlyInline):
    model = FlasherPhoto
    fk_name = "router"
    fields = ("thumbnail", "caption", "taken_at", "received_by")
    readonly_fields = fields
    ordering = ("-taken_at",)

    @admin.display(description="Foto")
    def thumbnail(self, obj):
        return _photo_thumbnail(obj, 80)


class RouterRecordAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    """The routers the app set up - with their credentials versions (values
    on a logged click), reports and backups. Written by the app only."""

    list_display = ("serial", "model", "firmware", "ssid", "last_seen", "updated_at", "updated_by")
    list_filter = ("model",)
    search_fields = ("serial", "imei", "mac", "model", "note")
    list_select_related = ("updated_by",)
    readonly_fields = (
        "serial", "model", "product_code", "imei", "mac", "batch", "firmware", "cert_fingerprint", "username",
        "access_json", "pending_access_json", "factory_access_json", "template_id", "template_version",
        "overrides_json", "last_seen", "note", "extra_json", "created_at", "updated_at", "updated_by",
    )
    fields = readonly_fields
    inlines = (CredentialsInline, ReportInline, BackupInline, PhotoInline)

    @admin.display(description="SSID")
    def ssid(self, obj):
        return (obj.access or {}).get("ssid")

    @admin.display(description="access")
    def access_json(self, obj):
        return pretty_json(obj.access)

    @admin.display(description="pending_access")
    def pending_access_json(self, obj):
        return pretty_json(obj.pending_access)

    @admin.display(description="factory_access")
    def factory_access_json(self, obj):
        return pretty_json(obj.factory_access)

    @admin.display(description="overrides")
    def overrides_json(self, obj):
        return pretty_json(obj.overrides)

    @admin.display(description="unbekannte Felder")
    def extra_json(self, obj):
        return pretty_json(obj.extra)

    def get_urls(self):
        view = self.admin_site.admin_view
        return [
            path("<int:pk>/credentials/<int:version>/", view(self.credentials_view),
                 name="flasher_routerrecord_credentials"),
            path("<int:pk>/backup/<int:backup_pk>/", view(self.backup_view), name="flasher_routerrecord_backup"),
            *super().get_urls(),
        ]

    def credentials_view(self, request, pk, version):
        _require(request, CREDENTIALS_PERMISSION)
        row = get_object_or_404(RouterCredentials.objects.using(DB).select_related("router"),
                                router_id=pk, version=version)

        def reveal():
            audit(request.user, FlasherAudit.Action.CREDENTIALS_REVEALED, serial=row.router.serial,
                  version=row.version)
            return json.dumps(crypto.decrypt_json(row.secret), indent=2, ensure_ascii=False)

        return _reveal_page(
            request, self, subject=f"Router {row.router.serial} – Zugangsdaten Version {row.version}",
            warning="Das Anzeigen wird mit Ihrem Namen protokolliert.", button="Zugangsdaten anzeigen",
            back_url=reverse("admin:flasher_routerrecord_change", args=[pk]), back_label=row.router.serial,
            reveal=reveal,
        )

    def backup_view(self, request, pk, backup_pk):
        _require(request, CREDENTIALS_PERMISSION)
        backup = get_object_or_404(RouterBackup.objects.using(DB).select_related("router"), router_id=pk,
                                   pk=backup_pk)
        if request.method == "POST":
            try:
                content = crypto.decrypt_bytes(backup.content)
            except crypto.Unreadable:
                raise Http404(UNREADABLE) from None
            audit(request.user, FlasherAudit.Action.BACKUP_DOWNLOADED, serial=backup.router.serial,
                  created=backup.created_text)
            response = HttpResponse(content, content_type="application/octet-stream")
            response["Content-Disposition"] = f'attachment; filename="{backup.file_name.replace(chr(34), "")}"'
            return response
        return _reveal_page(
            request, self, subject=f"Router {backup.router.serial} – Sicherung {backup.file_name}",
            warning="Die Sicherung enthält WLAN-Schlüssel und Passwort-Hashes. Das Herunterladen wird "
                    "mit Ihrem Namen protokolliert.", button="Herunterladen",
            back_url=reverse("admin:flasher_routerrecord_change", args=[pk]), back_label=backup.router.serial,
            reveal=lambda: None,
        )


class RouterReportAdmin(ReportColumns, ReadOnlyAdminMixin, admin.ModelAdmin):
    """Installation reports - by serial number and date, with the values read
    from them (mobile quality, Wi-Fi rating) to filter and sort by; the page
    of one shows the report as tables and its Wi-Fi measurement as a chart,
    the JSON as sent below."""

    list_display = ("router", "created", "mobile", "rsrp", "sinr", "wifi", "rssi", "loss", "rtt_p95",
                    "received_by")
    list_filter = ("mobile_quality", "wifi_rating", ("created", admin.DateFieldListFilter))
    search_fields = ("router__serial", "firmware", "mobile_operator")
    list_select_related = ("router", "received_by")
    date_hierarchy = "created"
    fieldsets = (
        (None, {"fields": ("router", "created", "created_text", "received_at", "received_by")}),
        ("Gerät", {"fields": ("device",)}),
        ("Mobilfunk", {"fields": ("modems",)}),
        ("Installation", {"fields": ("steps_done", "note")}),
        ("WLAN-Messung", {"fields": ("wifi_summary", "wifi_points_table", "wifi_chart", "wifi_problem")}),
        ("Bericht wie gesendet (JSON)", {"classes": ("collapse",), "fields": ("data_json",)}),
    )
    readonly_fields = (
        "router", "created", "created_text", "received_at", "received_by", "device", "modems", "steps_done", "note",
        "wifi_summary", "wifi_points_table", "wifi_chart", "wifi_problem", "data_json",
    )

    def get_queryset(self, request):
        return super().get_queryset(request).annotate(mobile_rank=_rank("mobile_quality"),
                                                      wifi_rank=_rank("wifi_rating"))

    @admin.display(description="Gerät")
    def device(self, obj):
        return report_html.device_table(obj.data or {})

    @admin.display(description="Modems")
    def modems(self, obj):
        return report_html.modems_table(obj.data or {})

    @admin.display(description="Schritte")
    def steps_done(self, obj):
        return report_html.steps_html(obj.data or {})

    @admin.display(description="Notiz")
    def note(self, obj):
        return report_html.note_html(obj.data or {})

    @admin.display(description="Übersicht")
    def wifi_summary(self, obj):
        return report_html.wifi_summary(obj.data or {})

    @admin.display(description="Messpunkte")
    def wifi_points_table(self, obj):
        return report_html.wifi_points_table(obj.data or {})

    @admin.display(description="Verlauf")
    def wifi_chart(self, obj):
        return report_html.wifi_chart(obj.data or {}) or "keine Zeitreihe"

    @admin.display(description="Bericht")
    def data_json(self, obj):
        return pretty_json(obj.data)


# ============================================================================== profiles


class ProfileVersionInline(ReadOnlyInline):
    model = FlasherProfileVersion
    fields = ("version", "created_at", "created_by", "name", "project_id", "deleted", "values")
    readonly_fields = fields
    ordering = ("-version",)
    show_change_link = False

    @admin.display(description="Konfiguration")
    def values(self, obj):
        url = reverse("admin:flasher_flasherprofile_version", args=[obj.profile_id, obj.version])
        return format_html('<a href="{}">anzeigen (wird protokolliert)</a>', url)


class FlasherProfileAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Device profiles with their versions - the configuration on a logged
    click. Deleted (soft) by the app; the versions stay."""

    list_display = ("name", "kind", "project_id", "device_hash", "version", "deleted_at", "updated_at",
                    "updated_by")
    list_filter = ("kind", ("deleted_at", admin.EmptyFieldListFilter))
    search_fields = ("name", "device_hash", "project_id")
    list_select_related = ("updated_by",)
    fields = ("id", "kind", "name", "device_hash", "project_id", "board_read_at", "version", "deleted_at",
              "created_at", "updated_at", "updated_by")
    readonly_fields = fields
    inlines = (ProfileVersionInline,)

    def get_urls(self):
        return [
            path("<uuid:pk>/version/<int:version>/", self.admin_site.admin_view(self.version_view),
                 name="flasher_flasherprofile_version"),
            *super().get_urls(),
        ]

    def version_view(self, request, pk, version):
        _require(request, PROFILE_PERMISSION)
        row = get_object_or_404(FlasherProfileVersion.objects.using(DB), profile_id=pk, version=version)

        def reveal():
            audit(request.user, FlasherAudit.Action.PROFILE_REVEALED, profile_id=row.profile_id,
                  version=row.version)
            content = crypto.decrypt_json(row.content)
            if content.get("config_py") is not None:
                return content["config_py"]
            return json.dumps(content.get("config"), indent=2, ensure_ascii=False)

        return _reveal_page(
            request, self, subject=f"Profil {row.name} – Version {row.version}",
            warning="Die Konfiguration enthält WLAN-Passwörter und den Geräte-Token. Das Anzeigen wird mit "
                    "Ihrem Namen protokolliert.", button="Konfiguration anzeigen",
            back_url=reverse("admin:flasher_flasherprofile_change", args=[pk]), back_label=row.name,
            reveal=reveal,
        )


class RouterCredentialsAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Every credentials version of every router - when, who, which fields;
    the values only on the router's logged click. Kept for good (PROTECT)."""

    list_display = ("router", "version", "changed", "created_at", "created_by", "values")
    list_filter = (("created_at", admin.DateFieldListFilter),)
    search_fields = ("router__serial", "created_by__username")
    list_select_related = ("router", "created_by")
    date_hierarchy = "created_at"
    fields = ("router", "version", "changed", "created_at", "created_by", "values")
    readonly_fields = fields
    ordering = ("-created_at", "-pk")

    @admin.display(description="Geänderte Felder")
    def changed(self, obj):
        return ", ".join(obj.changed_fields or []) or "-"

    values = CredentialsInline.values


class RouterBackupAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Configuration backups the app uploaded - the file (WLAN keys,
    password hashes) only as the router's logged download."""

    list_display = ("router", "created", "file_name", "size", "received_at", "received_by", "download")
    list_filter = (("created", admin.DateFieldListFilter),)
    search_fields = ("router__serial", "file_name", "sha256")
    list_select_related = ("router", "received_by")
    date_hierarchy = "created"
    fields = ("router", "created", "created_text", "file_name", "size", "sha256", "received_at", "received_by",
              "download")
    readonly_fields = fields
    ordering = ("-created", "-pk")

    download = BackupInline.download


class FlasherProfileVersionAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Every saved version of every profile - the metadata; the
    configuration (WLAN passwords, device token) only on a logged click."""

    list_display = ("profile", "version", "name", "kind", "project_id", "device_hash", "deleted", "created_at",
                    "created_by", "values")
    list_filter = ("kind", "deleted", ("created_at", admin.DateFieldListFilter))
    search_fields = ("name", "project_id", "device_hash", "profile__name")
    list_select_related = ("profile", "created_by")
    date_hierarchy = "created_at"
    fields = ("profile", "version", "kind", "name", "device_hash", "project_id", "board_read_at", "deleted",
              "created_at", "created_by", "values")
    readonly_fields = fields
    ordering = ("-created_at", "-pk")

    values = ProfileVersionInline.values


class FlasherPhotoAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    """Photos of installations the app sent - of a router and/or a device
    profile. Deleting one removes its file too (models.py)."""

    list_display = ("thumbnail", "serial", "profile_name", "device_hash", "caption", "taken_at", "received_by")
    list_display_links = ("thumbnail", "serial")
    list_filter = (("taken_at", admin.DateFieldListFilter),)
    search_fields = ("serial", "device_hash", "profile_name", "caption", "profile_id")
    list_select_related = ("received_by",)
    date_hierarchy = "taken_at"
    fields = ("preview", "caption", "serial", "router", "profile_id", "profile_name", "device_hash", "taken_at",
              "taken_at_text", "image", "content_type", "width", "height", "size", "sha256", "received_at",
              "received_by")
    readonly_fields = fields

    @admin.display(description="Foto")
    def thumbnail(self, obj):
        return _photo_thumbnail(obj, 60)

    @admin.display(description="Vorschau")
    def preview(self, obj):
        return _photo_thumbnail(obj, 480)


class FlasherAuditAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Who wrote what, who was handed credentials - never values."""

    list_display = ("at", "username", "action", "serial", "profile_id", "detail")
    list_filter = ("action",)
    search_fields = ("username", "serial", "profile_id")
    date_hierarchy = "at"
    fields = ("at", "user", "username", "action", "serial", "profile_id", "detail")
    readonly_fields = fields


class FlasherAssignmentAdmin(ViewOnlyAdminMixin, admin.ModelAdmin):
    """Which profiles and routers staff assigned to which user - managed on
    /staff/flasher/ in the portal (audited there)."""

    list_display = ("user", "profile", "router", "include_credentials", "assigned_at", "assigned_by")
    list_filter = ("include_credentials",)
    search_fields = ("user__username", "profile__name", "router__serial")
    list_select_related = ("user", "profile", "router", "assigned_by")
    fields = list_display
    readonly_fields = fields


FLASHER_ADMINS = [
    (RouterRecord, RouterRecordAdmin),
    (RouterCredentials, RouterCredentialsAdmin),
    (RouterReport, RouterReportAdmin),
    (RouterBackup, RouterBackupAdmin),
    (FlasherPhoto, FlasherPhotoAdmin),
    (FlasherProfile, FlasherProfileAdmin),
    (FlasherProfileVersion, FlasherProfileVersionAdmin),
    (FlasherAssignment, FlasherAssignmentAdmin),
    (FlasherAudit, FlasherAuditAdmin),
]
for _model, _admin in FLASHER_ADMINS:
    register_models.append({"model": _model, "admin": _admin, "custom": True})
    if not admin.site.is_registered(_model):
        admin.site.register(_model, _admin)
