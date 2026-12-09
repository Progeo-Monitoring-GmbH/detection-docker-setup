"""Photos of installations the app takes (docs/specs/lua_flasher.md 3.7):
POST photos/ with the image as base64 in JSON (the app's client speaks JSON
only). The id is the app's - sending a photo twice stores it once. The file
goes to MEDIA_ROOT/flasher/photos/ (served to staff only, AuthenticatedMediaView);
the row says what it shows and who sent it."""

import base64
import binascii
import hashlib
import io
import uuid

from django.core.files.base import ContentFile
from django.db import IntegrityError, transaction
from PIL import Image, UnidentifiedImageError

from progeo.flasher.common import DB, audit, bad_request, check_serial, json_object, parse_time, t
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
    profile (profile_id, device_hash, profile_name) or, with a caption,
    for nothing in particular."""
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
    if serial is None and profile_id is None and not caption:
        raise bad_request(t("Zum Foto fehlt ein Router, ein Profil oder eine Beschreibung.",
                            "The photo needs a router, a profile or a caption."))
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
