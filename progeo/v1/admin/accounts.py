"""Admins of the accounts, users, logins and module permissions."""

from django import forms
from django.contrib import admin
from django.contrib.auth.models import Permission, User
from django.contrib.contenttypes.models import ContentType
from django.db.models import Count
from django.forms import ModelForm
from django.utils import timezone

from progeo.helper.basics import ilog
from progeo.v1.admin.base import MultiDBModelAdmin, UserColumnMixin, register_models
from progeo.v1.admin_tools import ReadOnlyAdminMixin, badge
from progeo.v1.models import (
    MODULE_PERMISSION_CODES,
    AccessRequest,
    Account,
    DemoSession,
    LimitedToken,
    LoginLink,
    LoginPattern,
    MigrationInvite,
    ProgeoActivity,
    TwoFactorDevice,
    UserModulePermissions,
    UserProfile,
)

# ==============================================================================================
# Account database ("default")


class AccountAdmin(admin.ModelAdmin):
    list_display = ("name", "id", "db_name", "user_count", "raw_hash")
    search_fields = ("name", "db_name", "raw_hash")
    filter_horizontal = ("users",)
    readonly_fields = ("last_fetched", "last_updated")
    ordering = ("name",)

    def get_queryset(self, request):
        return super().get_queryset(request).annotate(_user_count=Count("users", distinct=True))

    @admin.display(description="Users", ordering="_user_count")
    def user_count(self, obj):
        return obj._user_count


class LimitedTokenAdmin(MultiDBModelAdmin):
    raw_id_fields = ["user", "account"]
    list_display = (
        "id", "purpose", "disabled", "valid_until", "account", "user", "check_counter", "uploaded_files", "created",
        "raw_hash",
    )
    list_display_links = ("id", "purpose")
    list_filter = ("disabled", "purpose", ("valid_until", admin.DateFieldListFilter))
    search_fields = ("raw_hash", "purpose", "user__username", "user__email")
    list_prefetch_related = ("account", "user")
    ordering = ("-pk",)
    actions = ("revoke_tokens",)

    @admin.action(description="Revoke the selected tokens (disabled)", permissions=("change",))
    def revoke_tokens(self, request, queryset):
        count = queryset.update(disabled=True)
        self.message_user(request, f"{count} token(s) revoked.")


class DemoSessionAdmin(admin.ModelAdmin):
    """Demo visits (read-only, see DemoSession)."""

    list_display = (
        "started_at", "token", "active_seconds", "requests", "logins", "last_seen_at", "language", "pages",
    )
    list_filter = ("token",)
    readonly_fields = [field.name for field in DemoSession._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


# ==============================================================================================
# Users, logins, access requests ("default")


class UserProfileAdmin(UserColumnMixin, admin.ModelAdmin):
    """Contact data of the users (mobile, messenger, mail language) -
    mirrored into the project databases on save."""
    list_display = (
        "user_display", "mobile", "messenger", "messenger_id", "language", "hide_archived_measurements",
        "matrix_connected_at",
    )
    list_filter = ("messenger", "language", "hide_archived_measurements",
                   ("matrix_connected_at", admin.EmptyFieldListFilter))
    search_fields = ("user__username", "user__email", "mobile", "messenger_id")
    list_select_related = ("user",)
    raw_id_fields = ("user",)
    readonly_fields = ("matrix_connected_at",)
    ordering = ("user__username",)


class LoginLinkStateFilter(admin.SimpleListFilter):
    title = "state"
    parameter_name = "state"

    def lookups(self, request, model_admin):
        return (("valid", "Valid"), ("used", "Used"), ("expired", "Expired"))

    def queryset(self, request, queryset):
        now = timezone.now()
        if self.value() == "valid":
            return queryset.filter(used_at__isnull=True, expires_at__gt=now)
        if self.value() == "used":
            return queryset.filter(used_at__isnull=False)
        if self.value() == "expired":
            return queryset.filter(used_at__isnull=True, expires_at__lte=now)
        return queryset


class LoginLinkAdmin(ReadOnlyAdminMixin, UserColumnMixin, admin.ModelAdmin):
    """One-time login links (magic links, invites, password resets). Only
    the SHA-256 of a token is stored - left out here."""
    list_display = ("created", "user_display", "purpose", "state", "expires_at", "used_at")
    list_filter = (LoginLinkStateFilter, "purpose", ("created", admin.DateFieldListFilter))
    search_fields = ("user__username", "user__email")
    list_select_related = ("user",)
    fields = ("user", "purpose", "created", "expires_at", "used_at", "state")
    readonly_fields = fields
    date_hierarchy = "created"
    ordering = ("-created", "-pk")
    actions = ("expire_links",)

    @admin.display(description="State")
    def state(self, obj):
        if obj.used_at:
            return badge("used", "muted")
        if obj.expires_at <= timezone.now():
            return badge("expired", "muted")
        return badge("valid", "ok")

    @admin.action(description="Expire the selected links now", permissions=("delete",))
    def expire_links(self, request, queryset):
        now = timezone.now()
        count = queryset.filter(used_at__isnull=True, expires_at__gt=now).update(expires_at=now)
        self.message_user(request, f"{count} link(s) expired.")


class TwoFactorDeviceAdmin(ReadOnlyAdminMixin, UserColumnMixin, admin.ModelAdmin):
    """Second factors (helper/two_factor.py) - the secret and the recovery
    code hashes are never shown. Deleting a row resets the user's 2FA: the
    next login sets it up again (e.g. after a lost phone)."""
    list_display = ("user_display", "confirmed", "confirmed_at", "recovery_codes_left", "created")
    list_filter = (("confirmed_at", admin.EmptyFieldListFilter),)
    search_fields = ("user__username", "user__email")
    list_select_related = ("user",)
    fields = ("user", "confirmed_at", "recovery_codes_left", "created")
    readonly_fields = fields
    ordering = ("user__username",)

    @admin.display(description="Confirmed", boolean=True, ordering="confirmed_at")
    def confirmed(self, obj):
        return obj.confirmed_at is not None

    @admin.display(description="Recovery codes left")
    def recovery_codes_left(self, obj):
        return len(obj.recovery_codes or [])


class LoginPatternAdmin(ReadOnlyAdminMixin, UserColumnMixin, admin.ModelAdmin):
    """Login patterns (helper/pattern_login.py) - who has one and when it was
    last used; the pattern's hash is never shown. Deleting a row removes the
    user's pattern login: they draw a new one in "Mein Konto"."""
    list_display = ("user_display", "created", "last_used_at")
    list_filter = (("last_used_at", admin.EmptyFieldListFilter),)
    search_fields = ("user__username", "user__email")
    list_select_related = ("user",)
    fields = ("user", "created", "last_used_at")
    readonly_fields = fields
    ordering = ("user__username",)


ACCESS_REQUEST_TONES = {
    AccessRequest.Status.UNVERIFIED: "muted",
    AccessRequest.Status.PENDING: "warn",
    AccessRequest.Status.APPROVED: "ok",
    AccessRequest.Status.REJECTED: "bad",
}


class AccessRequestAdmin(ReadOnlyAdminMixin, admin.ModelAdmin):
    """Requests for a portal account (public form) - approved or rejected on
    the staff page (it creates the access and sends the mails), only viewed
    here. The verification token hash is left out."""
    list_display = (
        "created", "status_badge", "full_name", "company", "email", "project", "language", "verified_at",
        "reviewed_at", "reviewed_by",
    )
    list_display_links = ("created", "full_name")
    list_filter = ("status", "language", ("created", admin.DateFieldListFilter))
    search_fields = ("email", "first_name", "last_name", "company", "project", "phone")
    list_select_related = ("reviewed_by", "user")
    date_hierarchy = "created"
    fields = (
        "status", "first_name", "last_name", "company", "email", "phone", "project", "message", "language",
        "privacy_accepted_at", "created", "verified_at", "verify_expires_at", "user", "reviewed_at", "reviewed_by",
        "review_note",
    )
    readonly_fields = fields
    ordering = ("-created",)

    @admin.display(description="Status", ordering="status")
    def status_badge(self, obj):
        return badge(obj.get_status_display(), ACCESS_REQUEST_TONES.get(obj.status))

    @admin.display(description="Name", ordering="last_name")
    def full_name(self, obj):
        return f"{obj.first_name} {obj.last_name}".strip()


class MigrationInviteAdmin(admin.ModelAdmin):
    """The one-time migration campaign (manage.py migration_invites --status)."""
    list_display = ("queued_at", "user", "status", "sent_at", "completed_at", "attempts", "error")
    list_filter = ("status",)
    search_fields = ("user__username", "user__email")
    raw_id_fields = ("user",)
    list_select_related = ("user",)


class ProgeoActivityAdmin(admin.ModelAdmin):
    """Usage events of normal users (read-only, see ProgeoActivity) - the
    aggregated view is GET /v1/activity/summary/."""

    list_display = ("created_at", "user", "kind", "path", "target", "duration_ms")
    list_filter = ("kind", ("created_at", admin.DateFieldListFilter))
    search_fields = ("path", "target", "user__username")
    list_select_related = ("user",)
    date_hierarchy = "created_at"
    readonly_fields = [field.name for field in ProgeoActivity._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


# ==============================================================================================
# Module permissions


class UserModulePermissionsAdminForm(ModelForm):
    module_permissions = forms.ModelMultipleChoiceField(
        queryset=Permission.objects.none(),
        required=False,
        widget=admin.widgets.FilteredSelectMultiple("Module permissions", is_stacked=False),
        help_text="Enable or disable module access flags for this user.",
    )

    class Meta:
        model = UserModulePermissions
        fields = ["username", "email", "is_active", "is_staff", "module_permissions"]

    _USER_DB = "default"

    @classmethod
    def _get_or_create_module_permissions(cls):
        content_type = ContentType.objects.db_manager(cls._USER_DB).get_for_model(
            UserModulePermissions,
            for_concrete_model=False,
        )
        perms = []
        labels_by_code = dict(UserModulePermissions._meta.permissions)
        for code in MODULE_PERMISSION_CODES:
            perm, _ = Permission.objects.using(cls._USER_DB).get_or_create(
                content_type=content_type,
                codename=code,
                defaults={"name": labels_by_code.get(code, code.replace("_", " ").title())},
            )
            perms.append(perm.pk)
        return Permission.objects.using(cls._USER_DB).filter(pk__in=perms).order_by("codename")

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        module_permission_qs = self._get_or_create_module_permissions()
        self.fields["module_permissions"].queryset = module_permission_qs

        if self.instance and self.instance.pk:
            self.fields["module_permissions"].initial = (
                self.instance.user_permissions
                .using(self._USER_DB)
                .filter(pk__in=module_permission_qs.values_list("pk", flat=True))
            )

    def apply_module_permissions(self, user):
        """Called from ModelAdmin.save_related() – always runs after obj is saved."""
        module_permission_qs = self._get_or_create_module_permissions()
        selected = self.cleaned_data.get("module_permissions")
        selected_ids = [perm.pk for perm in selected] if selected else []
        Through = User.user_permissions.through
        deleted, _ = Through.objects.using(self._USER_DB).filter(
            user_id=user.pk,
            permission_id__in=module_permission_qs.values_list("pk", flat=True),
        ).delete()
        created = 0
        if selected_ids:
            Through.objects.using(self._USER_DB).bulk_create(
                [Through(user_id=user.pk, permission_id=pid) for pid in selected_ids],
                ignore_conflicts=True,
            )
            created = len(selected_ids)
        ilog(
            f"apply_module_permissions | user={user.username} (pk={user.pk}) db={self._USER_DB}"
            f" | deleted={deleted} created={created} selected_ids={selected_ids}",
            tag="[MODULE-PERM]",
        )

    def save(self, commit=True):
        # Django admin calls this with commit=False; permission write happens in save_related().
        return super().save(commit=commit)


class UserModulePermissionsAdmin(admin.ModelAdmin):
    form = UserModulePermissionsAdminForm
    list_display = ("username", "email", "is_active", "is_staff", "enabled_module_permissions")
    search_fields = ("username", "email")
    list_filter = ("is_active", "is_staff")
    ordering = ("username",)
    fields = ("username", "email", "is_active", "is_staff", "module_permissions")

    def get_queryset(self, request):
        return super().get_queryset(request).filter(is_superuser=False)

    def has_add_permission(self, request):
        return False

    def has_delete_permission(self, request, obj=None):
        return False

    def save_related(self, request, form, formsets, change):
        super().save_related(request, form, formsets, change)
        form.apply_module_permissions(form.instance)

    @staticmethod
    def enabled_module_permissions(obj):
        db = "default"
        content_type = ContentType.objects.db_manager(db).get_for_model(
            UserModulePermissions,
            for_concrete_model=False,
        )
        enabled = obj.user_permissions.using(db).filter(
            codename__in=MODULE_PERMISSION_CODES,
            content_type=content_type,
        ).values_list("codename", flat=True)
        return ", ".join(sorted(enabled)) or "-"

    enabled_module_permissions.short_description = "Enabled module permissions"


# ==============================================================================================


register_models.extend([
    {"model": Account, "admin": AccountAdmin, "custom": True},
    {"model": LimitedToken, "admin": LimitedTokenAdmin, "custom": True},
    {"model": DemoSession, "admin": DemoSessionAdmin, "custom": True},
    {"model": MigrationInvite, "admin": MigrationInviteAdmin, "custom": True},
    {"model": UserProfile, "admin": UserProfileAdmin, "custom": True},
    {"model": LoginLink, "admin": LoginLinkAdmin, "custom": True},
    {"model": TwoFactorDevice, "admin": TwoFactorDeviceAdmin, "custom": True},
    {"model": LoginPattern, "admin": LoginPatternAdmin, "custom": True},
    {"model": AccessRequest, "admin": AccessRequestAdmin, "custom": True},
    {"model": ProgeoActivity, "admin": ProgeoActivityAdmin, "custom": True},
])

if not admin.site.is_registered(UserModulePermissions):
    admin.site.register(UserModulePermissions, UserModulePermissionsAdmin)
