"""LocationViewSet: the site photos (Baustellenfotos) of a location's project
(helper/site_photos.py) - for staff and for users whose ProgeoAccess rule of
the location carries the right (site_photos)."""
from django.http import HttpResponse
from rest_framework.decorators import action

from progeo.decorator import permission_denied_response, require_module_permissions
from progeo.helper import site_photos
from progeo.helper.basics import RequestFailed, RequestSuccess


class LocationSitePhotosMixin:
    """The site photo actions of LocationViewSet (/v1/location/<pk>/site-photos/...).
    The location lookup (_location: may the user open it at all) is the viewset's."""

    def _site_photos_location(self, request, pk):
        """(location, None) - or (None, 403) without the right to the photos."""
        location, account = self._location(request, pk)
        if not site_photos.may_view(request.user, location, account):
            return None, permission_denied_response(["site_photos"])
        return location, None

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path="site-photos", methods=["GET"])
    def site_photos(self, request, pk=None, *args, **kwargs):
        """GET: {project_ids, photos: [{id, project_id, name, folder, taken_at,
        created, content_type, size, width, height, has_thumbnail, version}],
        total} - the photos of the location's project and of the projects
        merged into it, by folder and when taken. The files: image/ below.
        403 (missing_permissions ["site_photos"]) without the right."""
        location, error = self._site_photos_location(request, pk)
        if error:
            return error
        return RequestSuccess(site_photos.list_photos(location))

    @require_module_permissions("module_locations_enabled")
    @action(detail=True, url_path=r"site-photos/(?P<photo_id>\d+)/image", methods=["GET"])
    def site_photo_image(self, request, pk=None, photo_id=None, *args, **kwargs):
        """GET: the photo's file, ?thumb=1 a small JPEG. Private: never in a
        shared cache; ?v=<version> changes with the file."""
        location, error = self._site_photos_location(request, pk)
        if error:
            return error
        photo = site_photos.get_photo(location, photo_id)
        result = site_photos.photo_content(photo, thumb=request.query_params.get("thumb") in ("1", "true")) \
            if photo is not None else None
        if result is None:
            return RequestFailed({"reason": "Photo not found"}, status=404)
        content, content_type = result
        response = HttpResponse(content, content_type=content_type)
        response["Cache-Control"] = "private, max-age=86400"
        response["X-Content-Type-Options"] = "nosniff"
        return response
