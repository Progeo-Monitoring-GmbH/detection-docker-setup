import time
from datetime import timedelta

from django.apps import apps
from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.authentication import TRANSFER_TOKEN_PURPOSE
from progeo.helper import airtable_device_configs as configs
from progeo.management.commands._base import BaseCommand
from progeo.v1.models import LimitedToken

BUSY_TRIES = 5


class Command(BaseCommand):
    help = (
        "Uploads the configs of devices confirmed on \"Gerät hinzufügen\" to\n"
        "Airtable as JSON files (helper/airtable_device_configs.py) - for devices\n"
        "confirmed before the upload existed, or whose upload gave up. Source: the\n"
        "devices' transfer tokens of the last --days days and their LUA Flasher\n"
        "profiles (a device without one: run create_device_profiles first - its\n"
        "profile has no Wi-Fi/router passwords, the server never kept them).\n"
        "A config already in Airtable is not uploaded twice (by file name).\n\n"
        "Examples:\n"
        "  python manage.py upload_device_configs --days 30 --dry-run\n"
        "  python manage.py upload_device_configs --days 30"
    )

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=30, help="Devices confirmed in the last N days (default 30).")
        parser.add_argument("--dry-run", action="store_true", help="Report, upload nothing.")

    def handle(self, *args, **options):
        if not apps.is_installed("progeo.flasher"):
            raise CommandError("The LUA Flasher module is off (FLASHER_ENABLED) - the configs come from its profiles.")
        if not configs.enabled():
            raise CommandError("The upload is off or Airtable is not configured (AIRTABLE_DEVICE_CONFIGS, "
                               "AIRTABLE_API_KEY, AIRTABLE_BASE_ID).")
        if options["days"] < 1:
            raise CommandError("--days must be at least 1.")
        since = timezone.now() - timedelta(days=options["days"])
        tokens = (LimitedToken.objects.using(DEFAULT_DB_ALIAS)
                  .filter(purpose=TRANSFER_TOKEN_PURPOSE, created__gte=since, raw_data__has_key="device")
                  .select_related("user").order_by("created"))
        counts = {"uploaded": 0, "skipped": 0, "failed": 0}
        for token in tokens:
            device_hash = str(token.raw_data["device"])
            profile = self._profile(device_hash, token.raw_data.get("project_id"))
            if profile is None:
                counts["skipped"] += 1
                self.stdout.write(f"  skip   {device_hash}: no LUA Flasher profile (create_device_profiles)")
                continue
            document = configs.profile_document(profile, token.created, token.user.username if token.user else None)
            if options["dry_run"]:
                counts["uploaded"] += 1
                self.stdout.write(f"  upload {device_hash} -> project {document['project_id']}")
                continue
            try:
                record_id = self._upload(document)
            except Exception as exc:  # noqa: BLE001 - report it, go on with the next device
                counts["failed"] += 1
                self.stdout.write(self.style.ERROR(f"  failed {device_hash}: {exc}"))
                continue
            counts["uploaded"] += 1
            self.stdout.write(f"  upload {device_hash} -> {record_id}")
        prefix = "Would upload" if options["dry_run"] else "Uploaded"
        self.stdout.write(self.style.SUCCESS(
            f"{prefix} {counts['uploaded']}, skipped {counts['skipped']}, failed {counts['failed']}."))

    @staticmethod
    def _profile(device_hash, project_id):
        """The device's profile as the app reads it (profiles.answer) - None without one."""
        from progeo.flasher.models import FlasherProfile
        from progeo.flasher.profiles import _current_row, answer

        profile = (FlasherProfile.objects.using(DEFAULT_DB_ALIAS)
                   .filter(device_hash=device_hash, project_id=str(project_id), deleted_at__isnull=True)
                   .order_by("created_at").first())
        return answer(profile, _current_row(profile)) if profile is not None else None

    @staticmethod
    def _upload(document):
        for attempt in range(BUSY_TRIES):
            try:
                return configs.upload(document)
            except configs.ProjectBusy:
                if attempt == BUSY_TRIES - 1:
                    raise
                time.sleep(2)
        return None
