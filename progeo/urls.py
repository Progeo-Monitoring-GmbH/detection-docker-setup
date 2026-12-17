"""Root URLconf: the admin (aadmin/), the REST API (v1/), JWT and auth-support
endpoints (api/), DRF token login and the monitoring auth check (auth/),
authenticated media, static files and the legacy PHP endpoints (GPRS,
Dragino, GeobaseWEB)."""
from django.conf import settings as django_settings
from django.contrib import admin
from django.http import HttpResponse
from django.urls import include, re_path
from django.views.static import serve
from rest_framework_simplejwt.views import (
    TokenBlacklistView,
    TokenRefreshView,
)

from progeo import views
from progeo.drf_router import CustomRouter
from progeo.v1.legacy.geobase import views as geobase_views
from progeo.v1.legacy.dragino import dragino_php
from progeo.v1.legacy.gprs import gprs_php
from progeo.v1.viewsets.access_viewset import (
    AccessRequestCreateView,
    AccessRequestMeView,
    AccessRequestVerifyCheckView,
    AccessRequestVerifyView,
    InviteCheckView,
    InviteConfirmView,
    LoginLinkExchangeView,
    LoginLinkRequestView,
    LoginOptionsView,
    MigrationCheckView,
    MigrationConfirmView,
    PasswordResetCheckView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    PatternLoginView,
    QrLoginView,
    StaffAccessRequestListView,
    StaffAccessRequestReviewView,
    StaffBreakerResetView,
    StaffMessagingView,
    StaffSuppressionDeleteView,
)
from progeo.v1.viewsets.base_viewsets import (
    AuthenticatedMediaView,
    ProgeoTokenObtainPairView,
    UserModulePermissionView,
)
from progeo.v1.viewsets.docker_viewset import DockerViewSet
from progeo.v1.viewsets.notification_viewset import (
    NotificationAcknowledgeView,
    NotificationLinkCheckView,
    NotificationOneClickUnsubscribeView,
    NotificationUnsubscribeView,
)
from progeo.v1.viewsets.staff_admin_viewset import (
    StaffUserBulkPermissionsView,
    StaffUserDeleteView,
    StaffUserDetailView,
    StaffUserImpersonateView,
    StaffUserInviteView,
    StaffUserListView,
    StaffUserPasswordView,
    StaffUserQrCodesView,
)
from progeo.v1.viewsets.whatsapp_viewset import whatsapp_webhook_view


def empty_favicon(request):
    return HttpResponse(status=204)


def health(request):
    """The frontend's "is the backend there" probe (frontend/src/maintenance.ts):
    no database, no authentication."""
    return HttpResponse(status=204)

base_router = CustomRouter()
base_router.register(r'docker', DockerViewSet, basename='docker')

urlpatterns = [
    re_path(r"^aadmin/", admin.site.urls, name="aadmin"),

    re_path(r"^v1/", include("progeo.v1.urls"), name="v1"),


    re_path(r"^api/token/refresh/$", TokenRefreshView.as_view(), name="token_refresh"),
    re_path(r"^api/token/logout/$", TokenBlacklistView.as_view(), name='token_logout'),
    re_path(r"^api/token/blacklist/$", TokenBlacklistView.as_view(), name='token_blacklist'),
    re_path(r"^api/token/$", ProgeoTokenObtainPairView.as_view(), name="token_obtain_pair"),
    re_path(r"^api/auth-support/module-permissions/$", UserModulePermissionView.as_view(), name="module_permissions"),
    re_path(r"^api/auth-support/staff/users/$", StaffUserListView.as_view(), name="staff_users"),
    re_path(r"^api/auth-support/staff/users/qr-codes/$", StaffUserQrCodesView.as_view(), name="staff_users_qr_codes"),
    re_path(r"^api/auth-support/staff/users/permissions/$", StaffUserBulkPermissionsView.as_view(),
            name="staff_users_permissions"),
    re_path(r"^api/auth-support/staff/users/(?P<pk>\d+)/update/$", StaffUserDetailView.as_view(), name="staff_user_update"),
    re_path(r"^api/auth-support/staff/users/(?P<pk>\d+)/password/$", StaffUserPasswordView.as_view(), name="staff_user_password"),
    re_path(r"^api/auth-support/staff/users/(?P<pk>\d+)/delete/$", StaffUserDeleteView.as_view(), name="staff_user_delete"),
    re_path(r"^api/auth-support/staff/users/(?P<pk>\d+)/invite/$", StaffUserInviteView.as_view(), name="staff_user_invite"),
    re_path(r"^api/auth-support/staff/users/(?P<pk>\d+)/impersonate/$", StaffUserImpersonateView.as_view(), name="staff_user_impersonate"),
    # Access requests, one-time login links, outbound overview (v1/viewsets/access_viewset.py).
    re_path(r"^api/auth-support/access-requests/$", AccessRequestCreateView.as_view(), name="access_request_create"),
    re_path(r"^api/auth-support/access-requests/verify/check/$", AccessRequestVerifyCheckView.as_view(),
            name="access_request_verify_check"),
    re_path(r"^api/auth-support/access-requests/verify/$", AccessRequestVerifyView.as_view(), name="access_request_verify"),
    re_path(r"^api/auth-support/access-requests/me/$", AccessRequestMeView.as_view(), name="access_request_me"),
    re_path(r"^api/auth-support/login-link/$", LoginLinkRequestView.as_view(), name="login_link_request"),
    re_path(r"^api/auth-support/login-link/exchange/$", LoginLinkExchangeView.as_view(), name="login_link_exchange"),
    re_path(r"^api/auth-support/login-options/$", LoginOptionsView.as_view(), name="login_options"),
    re_path(r"^api/auth-support/pattern-login/$", PatternLoginView.as_view(), name="pattern_login"),
    re_path(r"^api/auth-support/qr-login/$", QrLoginView.as_view(), name="qr_login"),
    re_path(r"^api/auth-support/invite/check/$", InviteCheckView.as_view(), name="invite_check"),
    re_path(r"^api/auth-support/invite/confirm/$", InviteConfirmView.as_view(), name="invite_confirm"),
    re_path(r"^api/auth-support/migration/check/$", MigrationCheckView.as_view(), name="migration_check"),
    re_path(r"^api/auth-support/migration/confirm/$", MigrationConfirmView.as_view(), name="migration_confirm"),
    re_path(r"^api/auth-support/password-reset/$", PasswordResetRequestView.as_view(), name="password_reset_request"),
    re_path(r"^api/auth-support/password-reset/check/$", PasswordResetCheckView.as_view(), name="password_reset_check"),
    re_path(r"^api/auth-support/password-reset/confirm/$", PasswordResetConfirmView.as_view(), name="password_reset_confirm"),
    re_path(r"^api/auth-support/staff/access-requests/$", StaffAccessRequestListView.as_view(), name="staff_access_requests"),
    re_path(r"^api/auth-support/staff/access-requests/(?P<pk>\d+)/approve/$",
            StaffAccessRequestReviewView.as_view(decision="approve"), name="staff_access_request_approve"),
    re_path(r"^api/auth-support/staff/access-requests/(?P<pk>\d+)/reject/$",
            StaffAccessRequestReviewView.as_view(decision="reject"), name="staff_access_request_reject"),
    re_path(r"^api/auth-support/notifications/check/$", NotificationLinkCheckView.as_view(), name="notification_link_check"),
    re_path(r"^api/auth-support/notifications/acknowledge/$", NotificationAcknowledgeView.as_view(), name="notification_acknowledge"),
    re_path(r"^api/auth-support/notifications/unsubscribe/$", NotificationUnsubscribeView.as_view(), name="notification_unsubscribe"),
    re_path(r"^api/auth-support/notifications/one-click/(?P<token>[A-Za-z0-9_-]{20,100})/$",
            NotificationOneClickUnsubscribeView.as_view(), name="notification_one_click"),
    re_path(r"^api/auth-support/staff/messaging/$", StaffMessagingView.as_view(), name="staff_messaging"),
    re_path(r"^api/auth-support/staff/messaging/breaker/reset/$", StaffBreakerResetView.as_view(), name="staff_messaging_breaker_reset"),
    re_path(r"^api/auth-support/staff/messaging/suppressions/(?P<pk>\d+)/delete/$", StaffSuppressionDeleteView.as_view(),
            name="staff_messaging_suppression_delete"),
    # Meta's delivery reports of our WhatsApp messages (v1/viewsets/whatsapp_viewset.py).
    re_path(r"^api/whatsapp/webhook/$", whatsapp_webhook_view, name="whatsapp_webhook"),
    re_path(r"^api/health/$", health, name="health"),
    re_path(r"^api/", include(base_router.urls)),

    re_path(r"^auth/login/", views.extended_obtain_auth_token_view, name="auth_login"),
    re_path(r"^auth/logout/", views.logout_view, name="auth_logout"),
    re_path(r"^auth/monitoring/$", views.monitoring_auth_view, name="monitoring_auth"),

    re_path(r"^media/(?P<path>.*)$", AuthenticatedMediaView.as_view(), name="authenticated-media"),
    re_path(r"^static/(?P<path>.*)$", serve, {"document_root": django_settings.STATIC_ROOT}),
    re_path(r"^favicon.ico", empty_favicon),

    # Legacy GPRS controllers: the old PHP endpoint of data-progeo.net (see
    # progeo/v1/legacy/gprs.py; nginx passes it through on plain http). The
    # ATOM DTU bridges (legacy/atom_bridge.py) send to /DB/gprs_<project>.php.
    re_path(r"^(?:DB/)?gprs_(?P<script>\d+(?:_h)?)\.php$", gprs_php, name="legacy_gprs"),

    # The Dragino receiver of legacyPro: the 1NCE platform posts every Dragino
    # packet here (progeo/v1/legacy/dragino.py; nginx passes it on port 80 too).
    re_path(r"^dragino/dragino\.php$", dragino_php, name="legacy_dragino"),

    # The GeobaseWEB folders of the old www.progeo.com (geologger, smartex):
    # progeo/v1/legacy/geobase (nginx: docker/nginx/snippets/geobase.conf,
    # no auth). Case-sensitive, like Apache.
    re_path(r"^GeobaseWEB/(?P<site>Afvalzorg|krefeld|stabi|C2)/catch\.php$", geobase_views.catch_php,
            name="geobase_catch"),
    # C2's second upload script - a copy of its catch.php.
    re_path(r"^GeobaseWEB/(?P<site>C2)/catchc\.php$", geobase_views.catch_php, name="geobase_catchc"),
    re_path(r"^GeobaseWEB/(?P<site>Afvalzorg|stabi|C2)/wdog\.php$", geobase_views.wdog_php, name="geobase_wdog"),
    re_path(r"^GeobaseWEB/Afvalzorg/files/live_(?P<code>hol|sch|nau)\.php$", geobase_views.live_php,
            name="geobase_live"),
    re_path(r"^GeobaseWEB/Afvalzorg/files/ack_(?P<code>hol|sch|nau)\.php$", geobase_views.ack_php,
            name="geobase_ack"),
    re_path(r"^GeobaseWEB/Afvalzorg/files/exec_(?P<code>hol|sch|nau)\.php$", geobase_views.exec_php,
            name="geobase_exec"),
    re_path(r"^GeobaseWEB/Afvalzorg/(?P<name>config[A-Za-z0-9]*\.(?:txt|bat))$", geobase_views.config_file,
            name="geobase_config"),
    re_path(r"^GeobaseWEB/stabi/reply\.php$", geobase_views.reply_php, name="geobase_reply"),
    re_path(r"^GeobaseWEB/C2/(?P<name>COM\.BAT|DATES\.TXT|TIME\.TXT|MEA1\.DAT|com\.bin)$",
            geobase_views.c2_download, name="geobase_c2_download"),
]

# Debug toolbar: only routed where it is installed (settings: DEBUG on).
if "debug_toolbar" in django_settings.INSTALLED_APPS:
    urlpatterns.append(re_path(r"^__debug__/", include("debug_toolbar.urls")))

# The portal as OpenID Connect provider for our Matrix server (progeo/oidc.py),
# only with a signing key and issuer (PORTAL_OIDC_KEY_FILE / PORTAL_OIDC_ISSUER).
# django.conf's settings, not the progeo.settings module: tests have their own.
if django_settings.PORTAL_OIDC_ENABLED:
    from progeo import oidc

    urlpatterns.append(re_path(r"^auth/oidc/", include((oidc.urlpatterns(), "oauth2_provider"))))
