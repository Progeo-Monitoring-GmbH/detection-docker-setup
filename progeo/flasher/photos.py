"""Photos of installations the app takes (docs/specs/lua_flasher.md 3.7):
POST photos/ with the image as base64 in JSON (the app's client speaks JSON
only). The id is the app's - sending a photo twice stores it once. The file
goes to MEDIA_ROOT/flasher/photos/ (served to staff only, AuthenticatedMediaView);
the row says what it shows and who sent it.

For the staff page /staff/flasher/ (3.8): GET photos/ lists them, newest
first, GET photos/<id>/image/ hands out the file (?thumb=1: a small JPEG),
POST photos/<id>/delete/ removes a photo with its file."""

import base64
import binascii
import hashlib
import io
import uuid

from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from django.db.models import Q
from PIL import Image, ImageOps, UnidentifiedImageError

from progeo.flasher.common import DB, audit, bad_request, check_serial, iso, json_object, not_found, parse_time, t
from progeo.flasher.models import FlasherAudit, FlasherPhoto

Action = FlasherAudit.Action

# The app sends at most 2048 px JPEGs (~1 MB); a little room for other clients.
MAX_PHOTO_BYTES = 15 * 1024 * 1024
MAX_PIXELS = 50_000_000
MAX_CAPTION = 2000
FORMATS = {"JPEG": ("image/jpeg", "jpg"), "PNG": ("image/png", "png")}

TOO_LARGE = t("Foto zu groß (höchstens 15 MB).", "Photo too large (at most 15 MB).")
NOT_AN_IMAGE = t("Kein JPEG- oder PNG-Bild.", "Not a JPEG or PNG image.")


def _uuid(value, field):
    try:
        return uuid.UUID(str(value))
    except ValueError:
        raise bad_request(t(f"{field}: UUID erwartet.", f"{field}: UUID expected.")) from None


def _text(data, field, limit):
    value = data.get(field)
    if value is None:
        return None
    if not isinstance(value, str) or len(value) > limit:
        raise bad_request(t(f"{field}: Text mit höchstens {limit} Zeichen erwartet.",
                            f"{field}: text of at most {limit} characters expected."))
    return value.strip() or None


def _image(data):
    """The decoded image, checked: (content, content type, extension, width, height)."""
    encoded = data.get("content_base64")
    if not isinstance(encoded, str) or not encoded:
        raise bad_request(t("content_base64 fehlt.", "content_base64 is missing."))
    # Android's Base64.DEFAULT breaks lines - whitespace is no content.
    encoded = "".join(encoded.split())
    if len(encoded) > (MAX_PHOTO_BYTES + 2) // 3 * 4:
        raise bad_request(TOO_LARGE)
    try:
        content = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise bad_request(t("content_base64 ist kein gültiges Base64.", "content_base64 is not valid Base64.")) from None
    if not content:
        raise bad_request(NOT_AN_IMAGE)
    if len(content) > MAX_PHOTO_BYTES:
        raise bad_request(TOO_LARGE)
    try:
        with Image.open(io.BytesIO(content)) as image:
            kind, (width, height) = image.format, image.size
            if kind not in FORMATS or width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise bad_request(NOT_AN_IMAGE)
            image.verify()
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError, ValueError):
        raise bad_request(NOT_AN_IMAGE) from None
    content_type, extension = FORMATS[kind]
    return content, content_type, extension, width, height


def _same(photo_id, sha256):
    """The photo already stored under `photo_id` - if it is this image."""
    existing = FlasherPhoto.objects.using(DB).filter(pk=photo_id).first()
    if existing is None:
        return None
    if existing.sha256 != sha256:
        raise bad_request(t("Diese Foto-ID gehört schon zu einem anderen Bild.",
                            "This photo id already belongs to another image."))
    return existing


def store_photo(data, user):
    """POST photos/ - returns (photo, new). For a router (serial), a device
    profile (profile_id, device_hash, profile_name) or for nothing in
    particular (taken on the app's start page); the caption is optional.
    Markings the user drew are part of the image."""
    from progeo.flasher.routers import _locked

    json_object(data)
    photo_id = _uuid(data.get("id"), "id")
    serial = data.get("serial") or None
    if serial is not None:
        check_serial(serial)
    profile_id = _uuid(data["profile_id"], "profile_id") if data.get("profile_id") else None
    device_hash = _text(data, "device_hash", 64)
    profile_name = _text(data, "profile_name", 255)
    caption = _text(data, "caption", MAX_CAPTION) or ""
    taken_text = data.get("taken_at")
    taken = parse_time(taken_text, "taken_at")
    if len(taken_text) > 64:
        raise bad_request(t("taken_at: zu lang.", "taken_at: too long."))
    content, content_type, extension, width, height = _image(data)
    sha256 = hashlib.sha256(content).hexdigest()

    existing = _same(photo_id, sha256)
    if existing is not None:
        audit(user, Action.PHOTO_STORED, serial=existing.serial, profile_id=existing.profile_id,
              photo=str(photo_id), new=False)
        return existing, False

    photo = FlasherPhoto(
        id=photo_id, serial=serial, profile_id=profile_id, device_hash=device_hash, profile_name=profile_name,
        caption=caption, taken_at=taken, taken_at_text=taken_text, content_type=content_type,
        size=len(content), width=width, height=height, sha256=sha256,
        received_by=user if getattr(user, "is_authenticated", False) else None,
    )
    # The file first: a row always has its file. Should the row fail, the file goes again.
    photo.image.save(f"{photo_id}.{extension}", ContentFile(content), save=False)
    try:
        with transaction.atomic(using=DB):
            if serial is not None:
                photo.router = _locked(serial)
            photo.save(using=DB, force_insert=True)
            audit(user, Action.PHOTO_STORED, serial=serial, profile_id=profile_id, photo=str(photo_id),
                  new=True, size=len(content))
    except IntegrityError:
        # The same photo arrived at the same moment (the app retried).
        photo.image.delete(save=False)
        existing = _same(photo_id, sha256)
        if existing is None:
            raise
        return existing, False
    except BaseException:
        photo.image.delete(save=False)
        raise
    return photo, True


# ---------------------------------------------------------------------------- the staff page

PAGE_SIZE = 48
MAX_PAGE_SIZE = 200
THUMB_PX = 480
# Searched by ?q= - what the page shows of a photo.
SEARCHED = ("caption", "serial", "profile_name", "device_hash", "received_by__username",
            "received_by__first_name", "received_by__last_name")


def _number(params, field, default, maximum):
    value = params.get(field)
    if value in (None, ""):
        return default
    try:
        number = int(value)
    except (TypeError, ValueError):
        raise bad_request(t(f"{field}: Zahl erwartet.", f"{field}: number expected.")) from None
    if number < 0:
        raise bad_request(t(f"{field}: Zahl erwartet.", f"{field}: number expected."))
    return min(number, maximum)


def photo_row(photo):
    """A photo as the staff page shows it - without the file (image/)."""
    sender = photo.received_by
    return {
        "id": str(photo.pk), "serial": photo.serial,
        "profile_id": str(photo.profile_id) if photo.profile_id else None,
        "device_hash": photo.device_hash, "profile_name": photo.profile_name,
        "caption": photo.caption, "taken_at": iso(photo.taken_at), "received_at": iso(photo.received_at),
        "received_by": ({"username": sender.username, "name": sender.get_full_name()} if sender else None),
        "content_type": photo.content_type, "size": photo.size, "width": photo.width, "height": photo.height,
    }


def list_photos(params):
    """GET photos/?q=&offset=&limit=: the photos, newest (taken) first - a
    page of them and how many match."""
    photos = FlasherPhoto.objects.using(DB).select_related("received_by").order_by("-taken_at", "-received_at")
    query = (params.get("q") or "").strip()
    for word in query.split():
        match = Q()
        for field in SEARCHED:
            match |= Q(**{f"{field}__icontains": word})
        photos = photos.filter(match)
    offset = _number(params, "offset", 0, 10**9)
    limit = _number(params, "limit", PAGE_SIZE, MAX_PAGE_SIZE) or PAGE_SIZE
    return {
        "photos": [photo_row(photo) for photo in photos[offset:offset + limit]],
        "total": photos.count(), "offset": offset, "limit": limit,
    }


def get_photo(photo_id):
    try:
        key = uuid.UUID(str(photo_id))
    except ValueError:
        raise not_found() from None
    photo = FlasherPhoto.objects.using(DB).filter(pk=key).first()
    if photo is None or not photo.image:
        raise not_found()
    return photo


def delete_photo(photo_id, user):
    """POST photos/<id>/delete/ (staff): the row and its file (post_delete
    in models.py) - audited with what it showed. An unknown id is a 404."""
    try:
        key = uuid.UUID(str(photo_id))
    except ValueError:
        raise not_found() from None
    with transaction.atomic(using=DB):
        photo = FlasherPhoto.objects.using(DB).select_for_update().filter(pk=key).first()
        if photo is None:
            raise not_found()
        audit(user, Action.PHOTO_DELETED, serial=photo.serial, profile_id=photo.profile_id, photo=str(key))
        photo.delete(using=DB)
    return {"deleted": True, "id": str(key)}


def photo_content(photo, thumb=False):
    """(bytes, content type) of the file - with `thumb` a JPEG of at most
    THUMB_PX px (for the page's tiles: the app's photos are ~1 MB each).
    A missing file is a 404."""
    try:
        with photo.image.open("rb") as file:
            content = file.read()
    except (FileNotFoundError, OSError):
        raise not_found() from None
    if not thumb:
        return content, photo.content_type
    with Image.open(io.BytesIO(content)) as image:
        image.draft("RGB", (THUMB_PX, THUMB_PX))
        small = ImageOps.exif_transpose(image).convert("RGB")
        small.thumbnail((THUMB_PX, THUMB_PX))
        out = io.BytesIO()
        small.save(out, format="JPEG", quality=80)
    return out.getvalue(), "image/jpeg"
