"""The routes of the password manager, under /v1/vault/ (progeo/v1/urls.py,
only with VAULT_ENABLED) - docs/specs/password_manager.md. Ids are UUIDs in
their canonical spelling; anything else is no route (404)."""

from django.urls import re_path

from progeo.vault import views

UUID = r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
VAULT = rf'(?P<vault_id>{UUID})'
ITEM = rf'(?P<item_id>{UUID})'
USER = r'(?P<user_id>[0-9]{1,9})'

urlpatterns = [
    re_path(r'^status/$', views.StatusView.as_view()),
    # The user's keys and the unlocked session.
    re_path(r'^keys/enroll/$', views.EnrollView.as_view()),
    re_path(r'^keys/kdf/$', views.KdfView.as_view()),
    re_path(r'^keys/unlock/$', views.UnlockView.as_view()),
    re_path(r'^keys/lock/$', views.LockView.as_view()),
    re_path(r'^keys/password/$', views.PasswordView.as_view()),
    re_path(r'^keys/reset/$', views.ResetView.as_view()),
    # The user's own sessions and audit entries.
    re_path(r'^activity/$', views.ActivityView.as_view()),
    # Who a vault can be shared with.
    re_path(r'^users/$', views.UsersView.as_view()),
    # Vaults, members, the vault key.
    re_path(r'^vaults/$', views.VaultsView.as_view()),
    re_path(rf'^vaults/{VAULT}/$', views.VaultView.as_view()),
    re_path(rf'^vaults/{VAULT}/members/$', views.MembersView.as_view()),
    re_path(rf'^vaults/{VAULT}/members/{USER}/$', views.MemberView.as_view()),
    re_path(rf'^vaults/{VAULT}/rotate/$', views.RotateView.as_view()),
    re_path(rf'^vaults/{VAULT}/audit/$', views.VaultAuditView.as_view()),
    # Items; lookup/ finds them for a login form.
    re_path(rf'^vaults/{VAULT}/items/$', views.ItemsView.as_view()),
    re_path(rf'^items/{ITEM}/$', views.ItemView.as_view()),
    re_path(r'^lookup/$', views.LookupView.as_view()),
    # Administration (module_vault_admin): members and the audit log - no content.
    re_path(r'^admin/vaults/$', views.AdminVaultsView.as_view()),
    re_path(rf'^admin/vaults/{VAULT}/$', views.AdminVaultView.as_view()),
    re_path(rf'^admin/vaults/{VAULT}/members/{USER}/$', views.AdminMemberView.as_view()),
    re_path(rf'^admin/users/{USER}/reset/$', views.AdminUserResetView.as_view()),
    re_path(rf'^admin/users/{USER}/sessions/$', views.AdminUserSessionsView.as_view()),
    re_path(r'^admin/audit/$', views.AdminAuditView.as_view()),
    re_path(r'^admin/audit/verify/$', views.AdminAuditVerifyView.as_view()),
]
