"""Site photos (Baustellenfotos) of a project, loaded from Airtable: the
documents table's records of Dokumententyp "Fotos" (helper/site_photos.py).
Kept in "default" by project number - the files go to
MEDIA_ROOT/site_photos/<project>/ (AuthenticatedMediaView serves that
folder to staff only; customers with the right fetch them through
/v1/location/<pk>/site-photos/...)."""

import os

from django.db import models
from django.db.models.signals import post_delete
from django.dispatch import receiver
from django.utils import timezone


def _project_folder(photo):
    return f"site_photos/{photo.project_id or 'none'}"


def site_photo_path(photo, file_name):
    """media/site_photos/<project>/<airtable record>.<ext>"""
    extension = os.path.splitext(file_name)[1].lower() or ".jpg"
    return f"{_project_folder(photo)}/{photo.airtable_id}{extension}"


def site_photo_thumb_path(photo, file_name):
    """media/site_photos/<project>/thumbs/<airtable record>.jpg"""
    return f"{_project_folder(photo)}/thumbs/{photo.airtable_id}.jpg"


class ProgeoSitePhoto(models.Model):
    """A site photo of a project - one record of the Airtable documents
    table (its file in "Anlage"). A HEIC photo is stored as JPEG (Airtable's
    full-size rendering: browsers show no HEIC), `original_type` says so."""

    # The documents record; the attachment id changes when the file is replaced.
    airtable_id = models.CharField(max_length=32, unique=True)
    attachment_id = models.CharField(max_length=32, blank=True, default="")
    # The project number ("Auftrag-ID zum Dokument") - None while the order has none.
    project_id = models.IntegerField(null=True, blank=True, db_index=True)
    order_record_id = models.CharField(max_length=32, blank=True, default="")
    name = models.CharField(max_length=255)
    # The SharePoint folder below the project's, e.g. "Fotos/Einweisung".
    folder = models.CharField(max_length=255, blank=True, default="")
    image = models.FileField(upload_to=site_photo_path, max_length=255)
    thumbnail = models.FileField(upload_to=site_photo_thumb_path, max_length=255, blank=True)
    content_type = models.CharField(max_length=64)
    original_type = models.CharField(max_length=64, blank=True, default="")
    size = models.PositiveIntegerField(default=0)
    width = models.PositiveIntegerField(default=0)
    height = models.PositiveIntegerField(default=0)
    sha256 = models.CharField(max_length=64, blank=True, default="")
    # When the photo was taken (EXIF), else unknown.
    taken_at = models.DateTimeField(null=True, blank=True)
    # When the document was created in Airtable.
    airtable_created = models.DateTimeField(null=True, blank=True)
    fetched_at = models.DateTimeField(default=timezone.now)

    class Meta:
        ordering = ["project_id", "folder", "taken_at", "name", "id"]
        verbose_name = "site photo"

    def __str__(self):
        return f"📷 {self.project_id or 'XXXX'} {self.folder}/{self.name}"


@receiver(post_delete, sender=ProgeoSitePhoto)
def _delete_site_photo_files(sender, instance, **kwargs):
    """A deleted photo takes its files along (admin, queryset delete, prune)."""
    for field in (instance.image, instance.thumbnail):
        if field:
            field.delete(save=False)
