"""The routes of the LUA Flasher module, under /v1/flasher/ (progeo/v1/urls.py,
only with FLASHER_ENABLED) - docs/specs/lua_flasher.md. The trailing slash is
optional; a malformed serial or profile id is answered by the view (400/404
as JSON), not by the URL resolver."""

from django.urls import re_path

from progeo.flasher.views import (
    AssignedView,
    AssignmentsRemoveView,
    AssignmentsView,
    PhotoDeleteView,
    PhotoImageView,
    PhotosView,
    ProfilesView,
    ProfileView,
    RouterBackupsView,
    RouterCredentialsView,
    RouterReportsView,
    RoutersView,
    RouterView,
)

SERIAL = r'(?P<serial>[^/]{1,64})'
PROFILE = r'(?P<profile_id>[^/]{1,64})'

urlpatterns = [
    re_path(r'^routers/?$', RoutersView.as_view()),
    re_path(rf'^routers/{SERIAL}/?$', RouterView.as_view()),
    re_path(rf'^routers/{SERIAL}/credentials/?$', RouterCredentialsView.as_view()),
    re_path(rf'^routers/{SERIAL}/reports/?$', RouterReportsView.as_view()),
    re_path(rf'^routers/{SERIAL}/backups/?$', RouterBackupsView.as_view()),
    re_path(r'^photos/?$', PhotosView.as_view()),
    re_path(r'^photos/(?P<photo_id>[^/]{1,64})/image/?$', PhotoImageView.as_view()),
    re_path(r'^photos/(?P<photo_id>[^/]{1,64})/delete/?$', PhotoDeleteView.as_view()),
    re_path(r'^profiles/?$', ProfilesView.as_view()),
    re_path(rf'^profiles/{PROFILE}/?$', ProfileView.as_view()),
    # What staff assigned to the user (the app) - and managing it (staff).
    re_path(r'^assigned/?$', AssignedView.as_view()),
    re_path(r'^assignments/?$', AssignmentsView.as_view()),
    re_path(r'^assignments/remove/?$', AssignmentsRemoveView.as_view()),
]
