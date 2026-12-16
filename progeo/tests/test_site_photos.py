"""Site photos (Baustellenfotos): who sees them (staff, or the right on the
ProgeoAccess rule), the location endpoints and loading them from Airtable
(helper/site_photos.py, manage.py site_photos)."""
import io

import pytest
from django.core.files.base import ContentFile
from django.utils import timezone
from PIL import Image

from progeo.helper import site_photos
from progeo.tests import factories as f
from progeo.v1.models import ProgeoAccess, ProgeoSitePhoto

LOCATION_PERMS = ("module_locations_enabled",)
NOTIF_PERMS = ("module_notifications_enabled", "module_notifications_add", "module_notifications_edit")


@pytest.fixture(autouse=True)
def media(settings, tmp_path):
    settings.MEDIA_ROOT = str(tmp_path)
    return tmp_path


def _image(kind="JPEG", size=(64, 48), color="red", taken=None):
    buffer = io.BytesIO()
    image = Image.new("RGB", size, color)
    if taken:
        exif = Image.Exif()
        exif.get_ifd(site_photos.EXIF_IFD)[site_photos.EXIF_DATETIME_ORIGINAL] = taken
        image.save(buffer, format=kind, exif=exif)
    else:
        image.save(buffer, format=kind)
    return buffer.getvalue()


def _photo(project_id, name="IMG_0001.jpg", folder="Fotos"):
    photo = ProgeoSitePhoto(airtable_id=f"rec{f.unique('p')[:14]}", project_id=project_id, name=name,
                            folder=folder, content_type="image/jpeg", sha256="ab" * 32)
    photo.image.save("x.jpg", ContentFile(_image()), save=False)
    photo.save(using="default")
    return photo


@pytest.fixture
def site():
    account = f.make_account()
    location = f.make_location(account, project_id=9101)
    return account, location


# ---------------------------------------------------------------------------- may_view

def test_staff_and_superusers_always_see_the_photos(site):
    _account, location = site
    assert site_photos.may_view(f.make_user(staff=True), location)
    assert site_photos.may_view(f.make_user(is_superuser=True), location)


def test_customers_need_the_right_on_their_access_rule(site):
    account, location = site
    single = f.make_user()
    f.make_access(location, single)
    member = f.make_user(accounts=[account])
    allowed = f.make_user()
    f.make_access(location, allowed, site_photos=True)

    assert not site_photos.may_view(single, location)
    # An account membership alone grants no photos.
    assert not site_photos.may_view(member, location)
    assert site_photos.may_view(allowed, location)
    # The right is per location.
    assert not site_photos.may_view(allowed, f.make_location(account, project_id=9102))


def test_the_demo_user_never_sees_photos(site):
    from progeo.helper.demo import DEMO_PERMISSION

    _account, location = site
    demo = f.make_user(perms=(DEMO_PERMISSION,))
    f.make_access(location, demo, site_photos=True)
    assert not site_photos.may_view(demo, location)


# ---------------------------------------------------------------------------- endpoints

def test_the_list_shows_the_photos_of_the_project_and_of_merged_projects(api_client, site):
    account, location = site
    f.make_location(account, project_id=9105, parent_location=location, merged_at=timezone.now())
    own, merged = _photo(9101, "a.jpg"), _photo(9105, "b.jpg")
    _photo(9999, "other.jpg")
    user = f.make_user(perms=LOCATION_PERMS)
    f.make_access(location, user, site_photos=True)
    api_client.force_authenticate(user=user)

    response = api_client.get(f"/v1/location/{location.pk}/site-photos/")

    assert response.status_code == 200, response.content
    body = response.json()
    assert {row["id"] for row in body["photos"]} == {own.pk, merged.pk}
    assert set(body["project_ids"]) == {9101, 9105}


def test_without_the_right_the_photos_are_refused(api_client, site):
    _account, location = site
    photo = _photo(9101)
    user = f.make_user(perms=LOCATION_PERMS)
    f.make_access(location, user)
    api_client.force_authenticate(user=user)

    assert api_client.get(f"/v1/location/{location.pk}/site-photos/").status_code == 403
    assert api_client.get(f"/v1/location/{location.pk}/site-photos/{photo.pk}/image/").status_code == 403


def test_the_image_and_its_thumbnail(api_client, site):
    _account, location = site
    photo = _photo(9101)
    api_client.force_authenticate(user=f.make_user(staff=True, perms=LOCATION_PERMS))

    response = api_client.get(f"/v1/location/{location.pk}/site-photos/{photo.pk}/image/")
    assert response.status_code == 200
    assert response["Content-Type"] == "image/jpeg"
    assert "private" in response["Cache-Control"]
    thumb = api_client.get(f"/v1/location/{location.pk}/site-photos/{photo.pk}/image/?thumb=1")
    assert thumb.status_code == 200 and thumb.content[:2] == b"\xff\xd8"


def test_a_photo_of_another_project_is_not_found(api_client, site):
    _account, location = site
    other = _photo(9999)
    api_client.force_authenticate(user=f.make_user(staff=True, perms=LOCATION_PERMS))
    assert api_client.get(f"/v1/location/{location.pk}/site-photos/{other.pk}/image/").status_code == 404


# ---------------------------------------------------------------------------- granting the right

def test_only_staff_grant_the_site_photo_right(api_client, site):
    account, location = site
    customer = f.make_user()
    rule = f.make_access(location, customer)
    manager = f.make_user(accounts=[account], perms=NOTIF_PERMS)
    api_client.force_authenticate(user=manager)
    url = f"/v1/location/{location.pk}/access/"

    assert api_client.post(url, {"id": rule.pk, "site_photos": True}, format="json").status_code == 403

    api_client.force_authenticate(user=f.make_user(staff=True, perms=NOTIF_PERMS))
    response = api_client.post(url, {"id": rule.pk, "site_photos": True}, format="json")
    assert response.status_code == 200, response.content
    assert response.json()["access"]["site_photos"] is True
    assert ProgeoAccess.objects.using(f.DB).get(pk=rule.pk).site_photos is True


def test_the_own_rule_exception_does_not_cover_the_site_photo_right(api_client, site):
    _account, location = site
    customer = f.make_user(perms=("module_notifications_enabled",))
    rule = f.make_access(location, customer)
    api_client.force_authenticate(user=customer)
    response = api_client.post(f"/v1/location/{location.pk}/access/", {"id": rule.pk, "site_photos": True},
                               format="json")
    assert response.status_code == 403
    assert ProgeoAccess.objects.using(f.DB).get(pk=rule.pk).site_photos is False


# ---------------------------------------------------------------------------- loading from Airtable

def _record(record_id, project="9101", filename="IMG_1.jpg", type_="image/jpeg", attachment_id="att1",
            folder="Fotos/Einweisung", with_file=True):
    fields = {
        "Name": filename,
        "Auftrag-ID zum Dokument": [project],
        "recordID Auftrag": ["recOrder000000001"],
        "SharePoint ID": f"/drives/b!x/root:/Projekte/{project}_Bau/{folder}/01ITEMID",
        "Created": "2025-07-17T08:00:00.000Z",
    }
    if with_file:
        fields["Anlage"] = [{
            "id": attachment_id, "filename": filename, "type": type_, "size": 1000,
            "url": f"https://files.test/{record_id}/{attachment_id}",
            "thumbnails": {"full": {"url": f"https://files.test/{record_id}/{attachment_id}/full"}},
        }]
    return {"id": record_id, "fields": fields}


@pytest.fixture
def downloads(monkeypatch):
    fetched = []
    files = {}

    def download(url):
        fetched.append(url)
        return files.get(url) or _image(taken="2025:07:17 10:30:00")

    monkeypatch.setattr(site_photos, "_download", download)
    return fetched, files


def test_sync_loads_new_photos_once(downloads):
    fetched, _files = downloads
    records = [_record("recAAAAAAAAAAAAA1"), _record("recAAAAAAAAAAAAA2", filename="IMG_2.jpg")]

    stats = site_photos.sync(records=records, log=lambda _m: None)
    again = site_photos.sync(records=records, log=lambda _m: None)

    assert stats["loaded"] == 2 and again["loaded"] == 0 and again["unchanged"] == 2
    assert len(fetched) == 2
    photo = ProgeoSitePhoto.objects.using("default").get(airtable_id="recAAAAAAAAAAAAA1")
    assert (photo.project_id, photo.folder, photo.name) == (9101, "Fotos/Einweisung", "IMG_1.jpg")
    # Local time, as the database keeps times (USE_TZ = False).
    assert photo.taken_at is not None and photo.taken_at.strftime("%Y-%m-%d %H:%M") == "2025-07-17 10:30"
    assert photo.image.name.startswith("site_photos/9101/") and photo.thumbnail


def test_sync_reloads_a_replaced_file_and_updates_metadata(downloads):
    fetched, _files = downloads
    site_photos.sync(records=[_record("recBBBBBBBBBBBBB1")], log=lambda _m: None)

    moved = site_photos.sync(records=[_record("recBBBBBBBBBBBBB1", project="9102")], log=lambda _m: None)
    replaced = site_photos.sync(records=[_record("recBBBBBBBBBBBBB1", project="9102", attachment_id="att2")],
                                log=lambda _m: None)

    assert moved["updated"] == 1 and moved["loaded"] == 0
    assert replaced["loaded"] == 1 and len(fetched) == 2
    photo = ProgeoSitePhoto.objects.using("default").get(airtable_id="recBBBBBBBBBBBBB1")
    assert (photo.project_id, photo.attachment_id) == (9102, "att2")


def test_sync_skips_non_images_and_counts_photos_without_file(downloads):
    records = [
        _record("recCCCCCCCCCCCCC1", filename="clip.mp4", type_="video/mp4"),
        _record("recCCCCCCCCCCCCC2", filename="IMG_9.HEIC", with_file=False),
    ]
    stats = site_photos.sync(records=records, log=lambda _m: None)
    assert (stats["skipped_not_image"], stats["no_file"], stats["loaded"]) == (1, 1, 0)


def test_a_heic_photo_is_loaded_from_the_airtable_rendering_as_jpeg(downloads):
    fetched, files = downloads
    record = _record("recDDDDDDDDDDDDD1", filename="IMG_1556.HEIC", type_="image/heic")
    files["https://files.test/recDDDDDDDDDDDDD1/att1/full"] = _image(kind="PNG")

    site_photos.sync(records=[record], log=lambda _m: None)

    assert fetched == ["https://files.test/recDDDDDDDDDDDDD1/att1/full"]
    photo = ProgeoSitePhoto.objects.using("default").get(airtable_id="recDDDDDDDDDDDDD1")
    # PNG stays PNG; the original type is remembered.
    assert (photo.content_type, photo.original_type) == ("image/png", "image/heic")


def test_sync_only_the_given_projects_and_prune(downloads):
    site_photos.sync(records=[_record("recEEEEEEEEEEEE01"), _record("recEEEEEEEEEEEE02", project="9200")],
                     log=lambda _m: None)

    only = site_photos.sync(records=[_record("recEEEEEEEEEEEE03", project="9200")], projects=[9200],
                            prune=True, log=lambda _m: None)

    assert only["loaded"] == 1 and only["pruned"] == 1
    remaining = set(ProgeoSitePhoto.objects.using("default").values_list("airtable_id", flat=True))
    assert {"recEEEEEEEEEEEE01", "recEEEEEEEEEEEE03"} <= remaining
    assert "recEEEEEEEEEEEE02" not in remaining


def test_prune_never_empties_everything_on_an_empty_answer(downloads):
    site_photos.sync(records=[_record("recFFFFFFFFFFFFF1")], log=lambda _m: None)
    stats = site_photos.sync(records=[], prune=True, log=lambda _m: None)
    assert stats["pruned"] == 0
    assert ProgeoSitePhoto.objects.using("default").filter(airtable_id="recFFFFFFFFFFFFF1").exists()


def test_dry_run_and_limit_load_nothing_beyond(downloads):
    fetched, _files = downloads
    records = [_record(f"recGGGGGGGGGGGG0{n}") for n in range(3)]
    dry = site_photos.sync(records=records, dry_run=True, log=lambda _m: None)
    limited = site_photos.sync(records=records, limit=1, log=lambda _m: None)
    assert dry["loaded"] == 3 and limited["loaded"] == 1 and limited["skipped_limit"] == 2
    assert len(fetched) == 1


def test_a_broken_file_is_reported_not_stored(downloads):
    _fetched, files = downloads
    files["https://files.test/recHHHHHHHHHHHHH1/att1"] = b"not an image"
    stats = site_photos.sync(records=[_record("recHHHHHHHHHHHHH1")], log=lambda _m: None)
    assert stats["failed"] == 1 and stats["errors"][0][0] == "recHHHHHHHHHHHHH1"
    assert not ProgeoSitePhoto.objects.using("default").filter(airtable_id="recHHHHHHHHHHHHH1").exists()


def test_prepare_image_converts_other_formats_to_jpeg():
    prepared = site_photos.prepare_image(_image(kind="TIFF", size=(80, 60)))
    assert (prepared["content_type"], prepared["extension"]) == ("image/jpeg", ".jpg")
    assert (prepared["width"], prepared["height"]) == (80, 60)
    with pytest.raises(site_photos.SitePhotoError):
        site_photos.prepare_image(b"nope")
