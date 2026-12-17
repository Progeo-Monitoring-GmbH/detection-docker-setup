"""After new secrets (scripts/rotate_secrets.sh): re-encrypts what is stored
encrypted with a key derived from the old ones, optionally logs everyone out
and sets the superuser's new password.

Runs with the NEW settings (the new django.env); the OLD values come from the
environment, never from the command line (that would end up in the shell
history and the process list):

  ROTATE_OLD_SECRET_KEY                      required
  ROTATE_OLD_TWO_FACTOR_ENCRYPTION_KEY       optional (empty: from SECRET_KEY)
  ROTATE_OLD_DEVICE_COMMAND_ENCRYPTION_KEY   optional (empty: from SECRET_KEY)
  ROTATE_OLD_FLASHER_ENCRYPTION_KEY          optional (empty: from SECRET_KEY)
  ROTATE_OLD_INTERFACE_ENCRYPTION_KEY        optional (empty: from SECRET_KEY)

Re-encrypted: the 2FA keys (TwoFactorDevice.secret, helper/two_factor.py)
the device commands' payloads/results/files (ProgeoDeviceCommand, in
"default" and every project database) and the LUA Flasher's router
credentials, router backups and device profiles (progeo/flasher - by SQL on
its tables, so also while FLASHER_ENABLED is off) and the Wi-Fi passwords of
the display modules' configurations (werk, same key), the interface config's
secrets (SMTP/Esendex passwords, messenger tokens, the owners' SMTP logins -
helper/config_secrets.py). Removed: the login patterns (LoginPattern,
helper/pattern_login.py) once the SECRET_KEY is new - they are stored as a
hash keyed with it, which nothing can convert; the users draw a new one in
"Mein Konto". A value the new key already reads is
left as it is - running it twice is safe. A value neither key reads is left
too and counted as "unreadable".

  --logout-everyone      sessions, login tokens (DRF Token) and every
                         refresh JWT (blacklisted). The devices' upload
                         tokens (LimitedToken) stay - they are no logins.
  --superuser-password   DJANGO_SUPERUSER_USERNAME gets DJANGO_SUPERUSER_PASSWORD
                         (from the environment, i.e. the new django.env).

Without --apply it only counts (dry run). Never prints a secret.
"""

import os

from django.core.management.base import BaseCommand, CommandError
from django.db import DEFAULT_DB_ALIAS, transaction

from progeo.flasher import crypto as flasher_crypto
from progeo.helper import config_secrets, device_commands, interface_config, two_factor

PREFIX = "fernet:"
COMMAND_FIELDS = ("payload_encrypted", "result_encrypted", "files_encrypted")
# The LUA Flasher's encrypted columns (progeo/flasher/models.py): table, column.
FLASHER_COLUMNS = (
    ("flasher_routercredentials", "secret"),
    ("flasher_routerbackup", "content"),
    ("flasher_flasherprofileversion", "content"),
    # The display modules' configurations (progeo/werk/module_configs.py) use the same key.
    ("werk_moduleconfigtemplate", "secret"),
)


def close_connection(alias):
    from django.db import connections

    connections[alias].close()


def _rotate(value, old, new):
    """(kind, new value): "rotated", "current", "plain" (not encrypted) or "unreadable"."""
    from cryptography.fernet import InvalidToken

    if not value or not value.startswith(PREFIX):
        return "plain", value
    token = value[len(PREFIX):].encode()
    try:
        new.decrypt(token)
        return "current", value
    except InvalidToken:
        pass
    try:
        plain = old.decrypt(token)
    except InvalidToken:
        return "unreadable", value
    return "rotated", PREFIX + new.encrypt(plain).decode()


class Counts(dict):
    def add(self, kind):
        self[kind] = self.get(kind, 0) + 1

    def text(self):
        return ", ".join(f"{kind}: {self.get(kind, 0)}" for kind in ("rotated", "current", "unreadable"))


class Command(BaseCommand):
    help = "Re-encrypts stored secrets after a key rotation (scripts/rotate_secrets.sh). Dry run without --apply."

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="write (default: only count)")
        parser.add_argument("--logout-everyone", action="store_true",
                            help="delete sessions and login tokens, blacklist every refresh JWT")
        parser.add_argument("--superuser-password", action="store_true",
                            help="set DJANGO_SUPERUSER_PASSWORD for DJANGO_SUPERUSER_USERNAME")

    def handle(self, *args, **options):
        old_secret_key = os.environ.get("ROTATE_OLD_SECRET_KEY", "")
        if not old_secret_key:
            raise CommandError("ROTATE_OLD_SECRET_KEY is not set (the SECRET_KEY before the rotation).")
        apply = options["apply"]

        def fernets(box, old_key_name):
            """The box's Fernet before the rotation (its old key of its own, else the old SECRET_KEY) and now."""
            old = box.key_secret(os.environ.get(old_key_name, ""), old_secret_key)
            return box.fernet_for(old), box.fernet()

        self._two_factor(*fernets(two_factor.BOX, "ROTATE_OLD_TWO_FACTOR_ENCRYPTION_KEY"), apply)
        self._device_commands(*fernets(device_commands.BOX, "ROTATE_OLD_DEVICE_COMMAND_ENCRYPTION_KEY"), apply)
        self._flasher(*fernets(flasher_crypto.BOX, "ROTATE_OLD_FLASHER_ENCRYPTION_KEY"), apply)
        self._interface(*fernets(config_secrets.BOX, "ROTATE_OLD_INTERFACE_ENCRYPTION_KEY"), apply)
        self._login_patterns(old_secret_key, apply)
        if options["logout_everyone"]:
            self._logout_everyone(apply)
        if options["superuser_password"]:
            self._superuser_password(apply)
        if not apply:
            self.stdout.write(self.style.WARNING("Dry run - nothing written. Run with --apply."))

    def _two_factor(self, old, new, apply):
        from progeo.v1.models import TwoFactorDevice

        counts = Counts()
        with transaction.atomic(using=DEFAULT_DB_ALIAS):
            for device in TwoFactorDevice.objects.using(DEFAULT_DB_ALIAS).select_for_update().only("pk", "secret"):
                kind, value = _rotate(device.secret, old, new)
                counts.add(kind)
                if kind == "rotated" and apply:
                    device.secret = value
                    device.save(using=DEFAULT_DB_ALIAS, update_fields=["secret"])
        self.stdout.write(f"2FA keys - {counts.text()}")

    def _device_commands(self, old, new, apply):
        from progeo.helper import project_dbs

        aliases = [DEFAULT_DB_ALIAS,
                   *(alias for alias in project_dbs.register_all_project_dbs() if project_dbs.is_project_alias(alias))]
        for alias in aliases:
            try:
                counts = self._device_commands_in(alias, old, new, apply)
            finally:
                # One project database after the other: hundreds of open
                # connections were "FATAL: sorry, too many clients already".
                if alias != DEFAULT_DB_ALIAS:
                    close_connection(alias)
            self.stdout.write(f"Device commands ({alias}) - {counts.text()}")

    def _device_commands_in(self, alias, old, new, apply):
        from progeo.v1.models import ProgeoDeviceCommand

        counts = Counts()
        with transaction.atomic(using=alias):
            rows = ProgeoDeviceCommand.objects.using(alias).select_for_update().only("pk", *COMMAND_FIELDS)
            for command in rows:
                changed = []
                for field in COMMAND_FIELDS:
                    kind, value = _rotate(getattr(command, field), old, new)
                    if kind == "plain":
                        continue
                    counts.add(kind)
                    if kind == "rotated":
                        setattr(command, field, value)
                        changed.append(field)
                if changed and apply:
                    command.save(using=alias, update_fields=changed)
        return counts

    def _flasher(self, old, new, apply):
        """The LUA Flasher's secrets - by SQL, row by row (a router backup is
        up to 10 MB): its tables exist also while the app is switched off."""
        from django.db import connections

        connection = connections[DEFAULT_DB_ALIAS]
        tables = set(connection.introspection.table_names())
        counts = Counts()
        for table, column in FLASHER_COLUMNS:
            if table not in tables:
                continue
            with transaction.atomic(using=DEFAULT_DB_ALIAS), connection.cursor() as cursor:
                cursor.execute(f"SELECT id FROM {table} ORDER BY id")
                for (pk,) in cursor.fetchall():
                    cursor.execute(f"SELECT {column} FROM {table} WHERE id = %s FOR UPDATE", [pk])
                    kind, value = _rotate(cursor.fetchone()[0], old, new)
                    if kind == "plain":
                        continue
                    counts.add(kind)
                    if kind == "rotated" and apply:
                        cursor.execute(f"UPDATE {table} SET {column} = %s WHERE id = %s", [value, pk])
        self.stdout.write(f"LUA Flasher secrets - {counts.text()}")

    def _interface(self, old, new, apply):
        """The secrets inside the SystemConfig rows (helper/interface_config.py)."""
        counts = Counts()
        changed = {}
        with transaction.atomic(using=DEFAULT_DB_ALIAS):
            for row, path, value in interface_config.stored_secret_values():
                kind, rotated = _rotate(value, old, new)
                if kind == "plain":
                    continue
                counts.add(kind)
                if kind == "rotated":
                    target = row.value
                    for part in path[:-1]:
                        target = target[part]
                    target[path[-1]] = rotated
                    changed[row.pk] = row
            if apply:
                for row in changed.values():
                    row.save(update_fields=["value"])
        self.stdout.write(f"Interface secrets - {counts.text()}")

    def _login_patterns(self, old_secret_key, apply):
        """Hashes keyed with the old SECRET_KEY match no drawn pattern any more."""
        from django.conf import settings

        from progeo.v1.models import LoginPattern

        patterns = LoginPattern.objects.using(DEFAULT_DB_ALIAS)
        if old_secret_key == settings.SECRET_KEY:
            self.stdout.write(f"Login patterns - {patterns.count()} kept (same SECRET_KEY)")
            return
        count = patterns.count()
        if apply:
            patterns.all().delete()
        self.stdout.write(f"Login patterns - {count} removed (the users draw a new one)")

    def _logout_everyone(self, apply):
        from progeo.helper import logout_all

        counts = logout_all.logout_everyone(apply=apply)
        self.stdout.write(f"Logout - {logout_all.summary(counts)}")

    def _superuser_password(self, apply):
        from django.contrib.auth.models import User

        username = os.environ.get("DJANGO_SUPERUSER_USERNAME", "")
        password = os.environ.get("DJANGO_SUPERUSER_PASSWORD", "")
        if not username or not password:
            raise CommandError("DJANGO_SUPERUSER_USERNAME / DJANGO_SUPERUSER_PASSWORD are not set.")
        user = User.objects.using(DEFAULT_DB_ALIAS).filter(username=username).first()
        if user is None:
            self.stdout.write(self.style.WARNING(f"Superuser {username} not found - password not set."))
            return
        if apply:
            user.set_password(password)
            user.save(using=DEFAULT_DB_ALIAS, update_fields=["password"])
        self.stdout.write(f"Superuser {username} - new password {'set' if apply else 'would be set'}.")
