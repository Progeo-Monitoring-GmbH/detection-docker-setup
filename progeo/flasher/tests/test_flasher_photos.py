"""Photos of installations (progeo/flasher/photos.py, docs/specs/lua_flasher.md
3.7): POST photos/ as the app's PhotoSync sends it - stored once per id, the
file under MEDIA_ROOT, checked to be an image, audited, shown in the admin."""

import base64
import io
import uuid

import pytest
from django.test import Client
from PIL import Image

from progeo.flasher import photos
from progeo.flasher.models import FlasherAudit, FlasherPhoto, RouterRecord
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

URL = "/v1/flasher/photos/"
FLASHER = "module_flasher_enabled"
SERIAL = "6009511745"
PROFILE_ID = "6f1c2d3e-4b5a-4c7d-9e8f-0a1b2c3d4e5f"


def image_bytes(kind="JPEG", size=(64, 48), color=(200, 90, 40)):
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format=kind)
    return buffer.getvalue()


JPEG = image_bytes()


def body(content=JPEG, **changes):
    return {
        "id": str(uuid.uuid4()),
        "serial": SERIAL,
        "caption": "Router im Schaltschrank, Antenne außen",
        "taken_at": "2026-12-09T10:15:30+01:00",
        "file_name": "x.jpg",
        "content_type": "image/jpeg",
        "content_base64": base64.b64encode(content).decode(),
        **changes,
    }


@pytest.fixture(autouse=True)
def media(settings, tmp_path):
    settings.MEDIA_ROOT = str(tmp_path)
    return tmp_path


@pytest.fixture
def installer(api_client):
    user = f.make_user(perms=(FLASHER,))
    api_client.force_authenticate(user=user)
    return user


def post(api_client, data):
    return api_client.post(URL, data, format="json")


# ============================================================================== access


def test_without_login_401(api_client):
    response = post(api_client, body())
    assert response.status_code == 401
    assert not FlasherPhoto.objects.using(f.DB).exists()


def test_without_the_permission_403_names_it(api_client):
    api_client.force_authenticate(user=f.make_user())
    response = post(api_client, body())
    assert response.status_code == 403
    assert response.json()["missing_permissions"] == [FLASHER]
    assert not FlasherPhoto.objects.using(f.DB).exists()


# ============================================================================== storing


def test_a_router_photo_is_stored_with_its_file(api_client, installer, media):
    data = body()
    response = post(api_client, data)
    assert response.status_code == 200
    assert response.json() == {"stored": True, "id": data["id"], "new": True}

    photo = FlasherPhoto.objects.using(f.DB).get(pk=data["id"])
    assert photo.serial == SERIAL
    assert photo.router == RouterRecord.objects.using(f.DB).get(serial=SERIAL)
    assert photo.caption == data["caption"]
    assert photo.taken_at_text == data["taken_at"]
    assert (photo.content_type, photo.width, photo.height, photo.size) == ("image/jpeg", 64, 48, len(JPEG))
    assert photo.received_by == installer
    assert photo.image.name.startswith("flasher/photos/") and photo.image.name.endswith(f"{data['id']}.jpg")
    assert (media / photo.image.name).read_bytes() == JPEG

    entry = FlasherAudit.objects.using(f.DB).get(action=FlasherAudit.Action.PHOTO_STORED)
    assert entry.serial == SERIAL
    assert entry.detail == {"photo": data["id"], "new": True, "size": len(JPEG)}


def test_a_profile_photo_needs_no_router(api_client, installer):
    data = body(serial=None, profile_id=PROFILE_ID, device_hash="7011-03", profile_name="Halle 3", caption="")
    assert post(api_client, data).status_code == 200
    photo = FlasherPhoto.objects.using(f.DB).get(pk=data["id"])
    assert photo.router is None
    assert str(photo.profile_id) == PROFILE_ID
    assert (photo.device_hash, photo.profile_name, photo.caption) == ("7011-03", "Halle 3", "")
    assert not RouterRecord.objects.using(f.DB).exists()


def test_a_png_is_taken_too(api_client, installer):
    data = body(image_bytes("PNG"))
    assert post(api_client, data).status_code == 200
    photo = FlasherPhoto.objects.using(f.DB).get(pk=data["id"])
    assert photo.content_type == "image/png"
    assert photo.image.name.endswith(".png")


def test_sending_it_again_stores_it_once(api_client, installer):
    data = body()
    assert post(api_client, data).json()["new"] is True
    again = post(api_client, data)
    assert again.status_code == 200
    assert again.json() == {"stored": True, "id": data["id"], "new": False}
    assert FlasherPhoto.objects.using(f.DB).count() == 1


def test_the_same_id_for_another_image_is_refused(api_client, installer):
    data = body()
    post(api_client, data)
    response = post(api_client, {**data, "content_base64": base64.b64encode(image_bytes(color=(1, 2, 3))).decode()})
    assert response.status_code == 400
    assert FlasherPhoto.objects.using(f.DB).count() == 1


def test_base64_with_line_breaks_is_fine(api_client, installer):
    encoded = base64.encodebytes(JPEG).decode()  # 76 characters per line, like Android's Base64.DEFAULT
    assert "\n" in encoded
    assert post(api_client, body(content_base64=encoded)).status_code == 200


# ============================================================================== refused


@pytest.mark.parametrize("changes", [
    {"id": "nicht-uuid"},
    {"id": None},
    {"serial": "abc"},
    {"profile_id": "kein-profil"},
    {"taken_at": "gestern"},
    {"taken_at": None},
    {"caption": "x" * (photos.MAX_CAPTION + 1)},
    {"device_hash": "x" * 65},
    {"content_base64": None},
    {"content_base64": "nicht base64!"},
    {"content_base64": base64.b64encode(b"GIF89a not a photo").decode()},
    {"content_base64": base64.b64encode(image_bytes("GIF")).decode()},
    {"content_base64": base64.b64encode(JPEG[: len(JPEG) // 2]).decode()},
    {"serial": None, "profile_id": None, "caption": "  "},
])
def test_bad_input_is_400_with_a_reason(api_client, installer, media, changes):
    response = post(api_client, body(**changes))
    assert response.status_code == 400
    assert response.json()["reason"]
    assert not FlasherPhoto.objects.using(f.DB).exists()
    assert not list(media.rglob("*.*"))


def test_reason_in_english_for_the_english_app(api_client, installer):
    response = api_client.post(URL, body(content_base64="AAAA"), format="json", HTTP_ACCEPT_LANGUAGE="en")
    assert response.json() == {"reason": "Not a JPEG or PNG image."}


def test_too_large_is_refused_before_decoding(api_client, installer, monkeypatch):
    monkeypatch.setattr(photos, "MAX_PHOTO_BYTES", len(JPEG) - 1)
    response = post(api_client, body())
    assert response.status_code == 400
    assert "15 MB" in response.json()["reason"]


def test_a_photo_without_router_or_profile_needs_a_caption(api_client, installer):
    data = body(serial=None, caption="Zählerschrank Halle 2")
    assert post(api_client, data).status_code == 200
    assert FlasherPhoto.objects.using(f.DB).get(pk=data["id"]).router is None


# ============================================================================== admin, deleting


def test_admin_lists_and_shows_the_photo(api_client, installer):
    data = body()
    post(api_client, data)
    staff = f.make_user(staff=True, is_superuser=True)
    client = Client()
    client.force_login(staff)
    listing = client.get("/aadmin/flasher/flasherphoto/", secure=True)
    assert listing.status_code == 200
    assert f"{data['id']}.jpg" in listing.content.decode()
    detail = client.get(f"/aadmin/flasher/flasherphoto/{data['id']}/change/", secure=True)
    assert detail.status_code == 200
    assert f"{data['id']}.jpg" in detail.content.decode()
    router = RouterRecord.objects.using(f.DB).get(serial=SERIAL)
    assert f"{data['id']}.jpg" in client.get(f"/aadmin/flasher/routerrecord/{router.pk}/change/", secure=True).content.decode()


def test_deleting_a_photo_removes_its_file(api_client, installer, media):
    data = body()
    post(api_client, data)
    photo = FlasherPhoto.objects.using(f.DB).get(pk=data["id"])
    path = media / photo.image.name
    assert path.exists()
    photo.delete()
    assert not path.exists()
