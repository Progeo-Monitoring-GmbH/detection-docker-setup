"""Admin pages of the password manager - loaded only with the app installed
(settings.VAULT_ENABLED). Read-only, all of them: there is nothing to edit
that a client did not encrypt or sign, and no page shows a ciphertext, a
sealed key or a verifier - only who, what, when."""

from django.contrib import admin

from progeo.vault.models import Vault, VaultAudit, VaultDevice, VaultKeyset, VaultMember


class _ReadOnly(admin.ModelAdmin):
    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(VaultKeyset)
class VaultKeysetAdmin(_ReadOnly):
    list_display = ("user", "suite", "fingerprint", "kdf_memory_kib", "kdf_iterations", "created_at",
                    "password_changed_at")
    fields = ("user", "suite", "fingerprint", "kdf", "kdf_memory_kib", "kdf_iterations", "kdf_parallelism",
              "failed_unlocks", "created_at", "updated_at", "password_changed_at")
    search_fields = ("user__username", "user__email", "fingerprint")


@admin.register(VaultDevice)
class VaultDeviceAdmin(_ReadOnly):
    list_display = ("user", "client", "user_agent", "first_ip", "last_ip")
    fields = ("user", "client", "user_agent", "first_seen_at", "last_seen_at", "first_ip", "last_ip")
    search_fields = ("user__username", "user__email", "last_ip")


class _MemberInline(admin.TabularInline):
    model = VaultMember
    fields = ("user", "role", "key_version", "granted_by", "created_at")
    readonly_fields = fields
    extra = 0
    can_delete = False

    def has_add_permission(self, request, obj=None):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(Vault)
class VaultAdmin(_ReadOnly):
    list_display = ("id", "kind", "owner", "key_version", "rotation_required", "created_by", "created_at")
    list_filter = ("kind", "rotation_required")
    fields = ("id", "kind", "owner", "key_version", "rotation_required", "created_by", "created_at", "updated_at")
    inlines = (_MemberInline,)


@admin.register(VaultAudit)
class VaultAuditAdmin(_ReadOnly):
    list_display = ("id", "created_at", "username", "action", "vault_id", "item_id", "target_user_id", "ip")
    list_filter = ("action",)
    search_fields = ("username", "vault_id", "item_id")
    date_hierarchy = "created_at"
