"""Site photos (Baustellenfotos) of a location's project.

Who sees them: ProGeo staff (is_staff) and superusers always, everyone else
only with the right on their ProgeoAccess row of the location
(ProgeoAccess.site_photos, set by staff) - an account membership alone
grants none. The demo user never.

Where they come from: the Airtable documents table (AIRTABLE_DOCUMENTS_TABLE,
"Dokumente"), records of Dokumententyp "Fotos" whose file ("Anlage") is an
image - the project's SharePoint folder "Fotos" and its subfolders. sync()
copies them into ProgeoSitePhoto (files under MEDIA_ROOT/site_photos/), as
`manage.py site_photos` does: Airtable's file URLs expire after a few hours,
so the photos are kept here. Photos Airtable only knows by a SharePoint link
(no "Anlage") cannot be fetched without a SharePoint login - sync() counts
them as `no_file`.

A location shows the photos of its project number and of the projects merged
into it (their devices moved there, helper/location_merge.py).
"""
import hashlib
import io
import re
from datetime import datetime

import requests
from django.conf import settings
from django.core.files.base import ContentFile
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from PIL import Image, ImageOps, UnidentifiedImageError

from progeo.helper.airtable import AirtableHelper
from progeo.helper.basics import wlog

PHOTO_TYPE = "Fotos"
DB = "default"
RECORD_FIELDS = ["Name", "Anlage", "Auftrag-ID zum Dokument", "recordID Auftrag", "SharePoint ID", "Created"]
# The SharePoint path of a document: .../Projekte/<project folder>/<folder>/<item id>
FOLDER_RE = re.compile(r"/Projekte/[^/]+/(.+)/[^/]+$")
IMAGE_NAME_RE = re.compile(r"\.(jpe?g|png|webp|gif|heic|heif|tiff?|bmp)$", re.I)
# Stored as they are: browsers show them. Anything else becomes a JPEG.
KEPT_FORMATS = {"JPEG": ("image/jpeg", ".jpg"), "PNG": ("image/png", ".png"), "WEBP": ("image/webp", ".webp")}
HEIC_TYPES = {"image/heic", "image/heif"}
MAX_BYTES = 80 * 1024 * 1024
MAX_PIXELS = 120_000_000
# A converted photo (HEIC, TIFF ...): at most this many px on its long side.
CONVERTED_PX = 4096
THUMB_PX = 480
TIMEOUT = (5, 30)
DOWNLOAD_TIMEOUT = (5, 120)
EXIF_IFD = 0x8769
EXIF_DATETIME_ORIGINAL = 36867
EXIF_DATETIME = 306


class SitePhotoError(Exception):
    """A photo that cannot be loaded - the message says why."""


# ---------------------------------------------------------------------------- who sees them

def may_view(user, location, account=None) -> bool:
    """May `user` see the site photos of `location`? Staff and superusers
    always; others with ProgeoAccess.site_photos on their rule of the location."""
    from progeo.helper.demo import is_demo_user
    from progeo.helper.project_dbs import location_db
    from progeo.v1.models import ProgeoAccess

    if user is None or not getattr(user, "is_authenticated", False) or location is None:
        return False
    if getattr(user, "is_superuser", False):
        return True
    if getattr(user, "is_staff", False):
        return True
    if is_demo_user(user):
        return False
    return ProgeoAccess.objects.using(location_db(location, account)).filter(
        location_id=location.pk, user_id=user.pk, site_photos=True
    ).exists()


def project_ids(location) -> list[int]:
    """The project numbers whose photos `location` shows: its own and those
    of the projects merged into it."""
    from progeo.v1.models import ProgeoLocation

    numbers = [location.project_id] if location.project_id is not None else []
    merged = (
        ProgeoLocation.objects.using(location._state.db or DB)
        .filter(parent_location_id=location.pk, merged_at__isnull=False, project_id__isnull=False)
        .values_list("project_id", flat=True)
    )
    numbers.extend(number for number in merged if number not in numbers)
    return numbers


def photos_of(location):
    from progeo.v1.models import ProgeoSitePhoto

    numbers = project_ids(location)
    if not numbers:
        return ProgeoSitePhoto.objects.using(DB).none()
    return ProgeoSitePhoto.objects.using(DB).filter(project_id__in=numbers).exclude(image="")


def _iso(value):
    return value.isoformat() if value else None


def photo_row(photo) -> dict:
    """A photo as the frontend lists it - the file via image/ (thumb=1: small)."""
    return {
        "id": photo.pk,
        "project_id": photo.project_id,
        "name": photo.name,
        "folder": photo.folder,
        "taken_at": _iso(photo.taken_at),
        "created": _iso(photo.airtable_created),
        "content_type": photo.content_type,
        "size": photo.size,
        "width": photo.width,
        "height": photo.height,
        "has_thumbnail": bool(photo.thumbnail),
        # Changes with the file: as ?v= on image/ the browser cache never shows an old one.
        "version": photo.sha256[:12],
    }


def list_photos(location) -> dict:
    """{"project_ids", "photos": [...], "total"} - by folder, then when taken."""
    photos = photos_of(location).order_by("project_id", "folder", "taken_at", "airtable_created", "name", "id")
    rows = [photo_row(photo) for photo in photos]
    return {"project_ids": project_ids(location), "photos": rows, "total": len(rows)}


def get_photo(location, photo_id):
    """The photo `photo_id` of the location's photos - None when it isn't one."""
    try:
        key = int(photo_id)
    except (TypeError, ValueError):
        return None
    return photos_of(location).filter(pk=key).first()


def photo_content(photo, thumb=False):
    """(bytes, content type) of the photo - with `thumb` its small JPEG
    (made now when the stored one is missing). None when the file is gone."""
    if thumb and photo.thumbnail:
        try:
            with photo.thumbnail.open("rb") as file:
                return file.read(), "image/jpeg"
        except OSError:
            pass
    try:
        with photo.image.open("rb") as file:
            content = file.read()
    except OSError:
        return None
    if not thumb:
        return content, photo.content_type
    try:
        return _thumbnail(content), "image/jpeg"
    except (UnidentifiedImageError, OSError, ValueError):
        return content, photo.content_type


# ---------------------------------------------------------------------------- images

def _thumbnail(content) -> bytes:
    with Image.open(io.BytesIO(content)) as image:
        image.draft("RGB", (THUMB_PX, THUMB_PX))
        small = ImageOps.exif_transpose(image).convert("RGB")
        small.thumbnail((THUMB_PX, THUMB_PX))
        out = io.BytesIO()
        small.save(out, format="JPEG", quality=80)
    return out.getvalue()


def _db_time(value):
    """`value` as the database keeps times: aware with USE_TZ, else naive
    local time (TIME_ZONE) - a naive `value` is local time already."""
    if value is None:
        return None
    zone = timezone.get_default_timezone()
    if settings.USE_TZ:
        return value if timezone.is_aware(value) else timezone.make_aware(value, zone)
    return timezone.make_naive(value, zone) if timezone.is_aware(value) else value


def _taken_at(image):
    """When the photo was taken (EXIF DateTimeOriginal, else DateTime) - local time."""
    try:
        exif = image.getexif()
        raw = exif.get_ifd(EXIF_IFD).get(EXIF_DATETIME_ORIGINAL) or exif.get(EXIF_DATETIME)
    except Exception:  # noqa: BLE001 - broken EXIF is no reason to drop the photo
        return None
    if not isinstance(raw, str):
        return None
    try:
        moment = datetime.strptime(raw.strip().rstrip("\x00"), "%Y:%m:%d %H:%M:%S")
    except ValueError:
        return None
    return _db_time(moment)


def prepare_image(content) -> dict:
    """The photo to store: {content, content_type, extension, width, height,
    taken_at, thumbnail}. JPEG/PNG/WebP stay as they are (with their EXIF),
    anything else Pillow reads becomes a JPEG. SitePhotoError when it is no image."""
    try:
        with Image.open(io.BytesIO(content)) as image:
            kind, (width, height) = image.format, image.size
            if width < 1 or height < 1 or width * height > MAX_PIXELS:
                raise SitePhotoError(f"unusable image size {width}x{height}")
            taken_at = _taken_at(image)
            if kind in KEPT_FORMATS:
                content_type, extension = KEPT_FORMATS[kind]
                stored = content
            else:
                converted = ImageOps.exif_transpose(image).convert("RGB")
                converted.thumbnail((CONVERTED_PX, CONVERTED_PX))
                out = io.BytesIO()
                converted.save(out, format="JPEG", quality=88)
                stored, content_type, extension = out.getvalue(), "image/jpeg", ".jpg"
                width, height = converted.size
        # Width/height as shown (EXIF orientation turns portrait photos).
        with Image.open(io.BytesIO(stored)) as image:
            shown = ImageOps.exif_transpose(image)
            width, height = shown.size
    except SitePhotoError:
        raise
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
        raise SitePhotoError(f"not a readable image ({exc})") from None
    return {
        "content": stored, "content_type": content_type, "extension": extension,
        "width": width, "height": height, "taken_at": taken_at, "thumbnail": _thumbnail(stored),
    }


# ---------------------------------------------------------------------------- Airtable

def _first(value):
    return value[0] if isinstance(value, list) and value else value


def _project_number(fields):
    raw = str(_first(fields.get("Auftrag-ID zum Dokument")) or "").strip()
    return int(raw) if raw.isdigit() else None


def _folder(fields):
    match = FOLDER_RE.search(str(fields.get("SharePoint ID") or ""))
    return match.group(1)[:255] if match else ""


def _attachment(fields):
    attachments = fields.get("Anlage") or []
    return attachments[0] if attachments and isinstance(attachments[0], dict) else None


def is_image_record(fields) -> bool:
    """A photo: its file is an image (or, without a file, its name says so)."""
    attachment = _attachment(fields)
    if attachment is not None:
        return str(attachment.get("type") or "").startswith("image/") or bool(
            IMAGE_NAME_RE.search(attachment.get("filename") or ""))
    return bool(IMAGE_NAME_RE.search(str(fields.get("Name") or "")))


def fetch_records(helper=None) -> list:
    """Every record of Dokumententyp "Fotos" (with the fields sync() reads)."""
    helper = helper or AirtableHelper(timeout=TIMEOUT)
    if not helper.configured:
        raise SitePhotoError("Airtable is not configured (AIRTABLE_API_KEY / AIRTABLE_BASE_ID)")
    table = helper.table(getattr(settings, "AIRTABLE_DOCUMENTS_TABLE", "") or "Dokumente")
    return table.all(formula=f"{{Dokumententyp}}='{PHOTO_TYPE}'", fields=RECORD_FIELDS)


def _download(url) -> bytes:
    try:
        with requests.get(url, stream=True, timeout=DOWNLOAD_TIMEOUT) as response:
            response.raise_for_status()
            chunks, size = [], 0
            for chunk in response.iter_content(256 * 1024):
                size += len(chunk)
                if size > MAX_BYTES:
                    raise SitePhotoError("file too large")
                chunks.append(chunk)
    except requests.RequestException as exc:
        raise SitePhotoError(f"download failed ({exc.__class__.__name__})") from None
    return b"".join(chunks)


def _source_url(attachment) -> tuple[str, str]:
    """(url, original type): a HEIC photo comes as Airtable's full-size
    rendering - Pillow reads no HEIC and browsers show none."""
    original_type = str(attachment.get("type") or "")
    if original_type in HEIC_TYPES or (attachment.get("filename") or "").lower().endswith((".heic", ".heif")):
        full = (attachment.get("thumbnails") or {}).get("full") or {}
        if not full.get("url"):
            raise SitePhotoError("HEIC without a rendering in Airtable")
        return full["url"], original_type or "image/heic"
    return attachment["url"], original_type


def _metadata(record) -> dict:
    fields = record.get("fields", {})
    attachment = _attachment(fields) or {}
    created = _db_time(parse_datetime(str(fields.get("Created") or record.get("createdTime") or "")))
    return {
        "project_id": _project_number(fields),
        "order_record_id": str(_first(fields.get("recordID Auftrag")) or "")[:32],
        "name": str(attachment.get("filename") or fields.get("Name") or record["id"])[:255],
        "folder": _folder(fields),
        "airtable_created": created,
    }


def store_record(record, existing=None):
    """Load the photo of `record` (with an `existing` row: replace its file).
    Returns the saved ProgeoSitePhoto; SitePhotoError when it cannot be loaded."""
    from progeo.v1.models import ProgeoSitePhoto

    fields = record.get("fields", {})
    attachment = _attachment(fields)
    if attachment is None:
        raise SitePhotoError("no file in Airtable")
    if (attachment.get("size") or 0) > MAX_BYTES:
        raise SitePhotoError("file too large")
    url, original_type = _source_url(attachment)
    prepared = prepare_image(_download(url))

    photo = existing or ProgeoSitePhoto(airtable_id=record["id"])
    if existing is not None:
        # The old files go first - else the new ones get a suffixed name. Should
        # the save below fail, the next sync finds the file missing and loads it.
        for field in (photo.image, photo.thumbnail):
            if field:
                field.delete(save=False)
    for key, value in _metadata(record).items():
        setattr(photo, key, value)
    photo.attachment_id = str(attachment.get("id") or "")[:32]
    photo.content_type = prepared["content_type"]
    photo.original_type = original_type if original_type != prepared["content_type"] else ""
    photo.size = len(prepared["content"])
    photo.width, photo.height = prepared["width"], prepared["height"]
    photo.sha256 = hashlib.sha256(prepared["content"]).hexdigest()
    photo.taken_at = prepared["taken_at"]
    photo.fetched_at = timezone.now()
    # The files first: a row always has its files.
    photo.image.save(f"{record['id']}{prepared['extension']}", ContentFile(prepared["content"]), save=False)
    photo.thumbnail.save(f"{record['id']}.jpg", ContentFile(prepared["thumbnail"]), save=False)
    try:
        photo.save(using=DB)
    except BaseException:
        if existing is None:
            photo.image.delete(save=False)
            photo.thumbnail.delete(save=False)
        raise
    return photo


def _file_present(photo) -> bool:
    try:
        return bool(photo.image) and photo.image.storage.exists(photo.image.name)
    except OSError:
        return False


def sync(projects=None, refresh=False, prune=False, dry_run=False, limit=None, records=None, log=wlog) -> dict:
    """Copy the site photos from Airtable: new ones and those whose file was
    replaced (another attachment id) or is missing here are loaded, the
    others only get their metadata (project number, folder, name) updated.
    `projects`: only these project numbers. `refresh`: load every file again.
    `prune`: delete the photos no longer in Airtable (of `projects`, if given).
    `dry_run`: only count. `limit`: load at most that many files.
    Returns the counts {loaded, updated, unchanged, no_file, failed, pruned,
    skipped_not_image, skipped_limit} and the "errors" [(record id, name, reason)]."""
    from progeo.v1.models import ProgeoSitePhoto

    wanted = {int(number) for number in projects} if projects else None
    records = fetch_records() if records is None else records
    existing = {photo.airtable_id: photo for photo in ProgeoSitePhoto.objects.using(DB).all()}
    stats = dict.fromkeys(
        ("loaded", "updated", "unchanged", "no_file", "failed", "pruned", "skipped_not_image", "skipped_limit"), 0)
    stats["errors"] = []
    seen = set()
    loads = 0
    for record in records:
        fields = record.get("fields", {})
        if not is_image_record(fields):
            stats["skipped_not_image"] += 1
            continue
        meta = _metadata(record)
        photo = existing.get(record["id"])
        if wanted is not None and meta["project_id"] not in wanted and (photo is None or photo.project_id not in wanted):
            continue
        seen.add(record["id"])
        attachment = _attachment(fields)
        if attachment is None:
            stats["no_file"] += 1
            stats["errors"].append((record["id"], meta["name"], "no file in Airtable (SharePoint only)"))
            continue
        current = (photo is not None and not refresh and photo.attachment_id == str(attachment.get("id") or "")
                   and _file_present(photo))
        if current:
            changed = {key: value for key, value in meta.items() if getattr(photo, key) != value}
            if changed and not dry_run:
                for key, value in changed.items():
                    setattr(photo, key, value)
                photo.save(using=DB, update_fields=list(changed))
            stats["updated" if changed else "unchanged"] += 1
            continue
        if limit is not None and loads >= limit:
            stats["skipped_limit"] += 1
            continue
        loads += 1
        if dry_run:
            stats["loaded"] += 1
            continue
        try:
            store_record(record, existing=photo)
        except SitePhotoError as exc:
            stats["failed"] += 1
            stats["errors"].append((record["id"], meta["name"], str(exc)))
            log(f"[site_photos] {meta['project_id']} {meta['name']}: {exc}")
            continue
        stats["loaded"] += 1
        log(f"[site_photos] {meta['project_id']} {meta['folder']}/{meta['name']} loaded")
    if prune and not seen:
        # Airtable listed no photo at all (of these projects): rather a wrong
        # table or filter than every photo deleted - nothing is pruned.
        log("[site_photos] no photos in Airtable - nothing pruned")
    elif prune:
        gone =ProgeoSitePhoto.objects.using(DB).exclude(airtable_id__in=seen)
        if wanted is not None:
            gone = gone.filter(Q(project_id__in=wanted))
        stats["pruned"] = gone.count()
        if not dry_run:
            # One by one: post_delete takes each photo's files along.
            for photo in gone:
                photo.delete(using=DB)
    return stats
