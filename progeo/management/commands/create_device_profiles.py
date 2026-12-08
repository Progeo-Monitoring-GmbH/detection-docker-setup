from datetime import timedelta

from django.apps import apps
from django.contrib.auth.models import User
from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.authentication import TRANSFER_TOKEN_PURPOSE
from progeo.helper import device_provisioning as provisioning
from progeo.helper.project_dbs import project_db_for, release_connection
from progeo.management.commands._base import BaseCommand
from progeo.v1.models import LimitedToken, ProgeoDevice


class Command(BaseCommand):
    help = (
        "Profiles of the LUA Flasher app for devices created on the provisioning\n"
        "page before it stored them itself (provision/confirm does since\n"
        "docs/specs/lua_flasher.md 4b). Source: the devices' transfer tokens of the last\n"
        "--days days; a device that already has a profile is skipped.\n\n"
        "The profile is rebuilt from what the server kept: model, sensors,\n"
        "interval, pulldown, device token and sample URL. The server never kept\n"
        "the Wi-Fi and router passwords, so the Lua profiles have an empty Wi-Fi\n"
        "(the app links one: \"Wi-Fi from a router\"); protective earth, rpi and\n"
        "the M5's threshold/poll/RS485 settings get the defaults, the firmware the\n"
        "current default bundle.\n\n"
        "Each profile is assigned to the --assign-to users (the app loads it then).\n\n"
        "Examples:\n"
        "  python manage.py create_device_profiles --days 30 --dry-run\n"
        "  python manage.py create_device_profiles --days 30 --assign-to installer1 --assign-to installer2"
    )

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=30, help="Devices created in the last N days (default 30).")
        parser.add_argument("--assign-to", action="append", default=[], metavar="USERNAME",
                            help="Assign the profiles to this user (repeatable).")
        parser.add_argument("--dry-run", action="store_true", help="Report, store nothing.")

    def handle(self, *args, **options):
        if not apps.is_installed("progeo.flasher"):
            raise CommandError("The LUA Flasher module is off (FLASHER_ENABLED).")
        from progeo.flasher import provisioned

        if options["days"] < 1:
            raise CommandError("--days must be at least 1.")
        users = self._users(options["assign_to"])
        since = timezone.now() - timedelta(days=options["days"])
        tokens = (LimitedToken.objects.using(DEFAULT_DB_ALIAS)
                  .filter(purpose=TRANSFER_TOKEN_PURPOSE, created__gte=since, raw_data__has_key="device")
                  .order_by("created"))
        counts = {"created": 0, "skipped": 0}
        for token in tokens:
            device_hash = str(token.raw_data["device"])
            project_id = token.raw_data.get("project_id")
            reason, plan = self._plan(token, device_hash, project_id, provisioned)
            if reason:
                counts["skipped"] += 1
                self.stdout.write(f"  skip   {device_hash}: {reason}")
                continue
            if not options["dry_run"]:
                provisioned.store_device_profile(plan, None, users, source="create_device_profiles")
            counts["created"] += 1
            kind = "M5" if plan["config_format"] == "m5" else "LUA"
            self.stdout.write(f"  create {device_hash} ({kind}, project {project_id})")
        prefix = "Would create" if options["dry_run"] else "Created"
        self.stdout.write(self.style.SUCCESS(
            f"{prefix} {counts['created']} profile(s), skipped {counts['skipped']}"
            + (f", assigned to {', '.join(user.username for user in users)}" if users else ", assigned to nobody")
            + "."))

    @staticmethod
    def _users(usernames):
        found = {user.username: user for user in User.objects.using(DEFAULT_DB_ALIAS)
                 .filter(username__in=usernames, is_active=True)}
        missing = [name for name in usernames if name not in found]
        if missing:
            raise CommandError(f"Unknown or inactive user: {', '.join(missing)}")
        return [found[name] for name in dict.fromkeys(usernames)]

    @staticmethod
    def _device(device_hash, project_id):
        """The device of the token - in its project database or "default"."""
        for db_name in dict.fromkeys([project_db_for(project_id), DEFAULT_DB_ALIAS]):
            try:
                device = ProgeoDevice.objects.using(db_name).filter(raw_hash=device_hash).first()
            finally:
                if db_name != DEFAULT_DB_ALIAS:
                    release_connection(db_name)
            if device is not None:
                return device
        return None

    def _plan(self, token, device_hash, project_id, provisioned):
        """(reason to skip, plan) - the plan of the device as far as the server kept it."""
        if project_id in (None, ""):
            return "the token names no project", None
        if token.disabled:
            return "its token is disabled", None
        if provisioned.has_profile(device_hash, project_id):
            return "has a profile already", None
        device = self._device(device_hash, project_id)
        if device is None:
            return "device not found", None
        try:
            settings = provisioning.parse_settings({
                "model": device.hardware,
                "sensors": token.raw_data.get("sensors") or device.sensor_count,
                "interval_sec": device.data_interval,
                "pulldown_resistance": device.pull_resistance,
            })
            url = provisioning.sample_url(project_id)
        except provisioning.ProvisionError as exc:
            return f"its settings are not valid for a config ({exc})", None
        return None, {
            **settings,
            "location": device.location_id,
            "project_id": project_id,
            "device_hash": device_hash,
            "token": token.raw_hash,
            "url": url,
        }
