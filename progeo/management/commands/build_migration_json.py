import json
from datetime import UTC, datetime
from pathlib import Path

from django.conf import settings
from django.core.management.base import CommandError

from progeo.helper import legacy_users
from progeo.management.commands._base import BaseCommand

DEFAULT_DIR = Path(settings.BASE_DIR) / "media" / "setup" / "migration"


class Command(BaseCommand):
    help = (
        "Build migration.json - the users of the old platform with their projects\n"
        "and notification settings - from the bad_*.php exports (helper/\n"
        "legacy_users.py). Reads bad_user.php.json, bad_reluser.php.json and\n"
        "bad_projects.php.json from --dir; touches no database.\n\n"
        "Only users who logged in during the last --months months move: give the\n"
        "login export with --logins. Without it the command refuses, unless\n"
        "--no-login-filter says to take every user.\n\n"
        "Run the result with: python manage.py import_users migration.json --dry-run\n\n"
        "Examples:\n"
        "  python manage.py build_migration_json --logins media/setup/migration/bad_usrlog.php.json\n"
        "  python manage.py build_migration_json --logins logins.json --months 24 --confirmed-only\n"
        "  python manage.py build_migration_json --no-login-filter -o /tmp/all_users.json"
    )

    def add_arguments(self, parser):
        parser.add_argument("--dir", default=str(DEFAULT_DIR), help="Folder with the bad_*.php.json exports.")
        parser.add_argument("--logins", help="Login export (JSON list: user id or email + login time); "
                                             "a bare file name is looked up in --dir too.")
        parser.add_argument("--months", type=int, default=36, help="Login window in months (default 36).")
        parser.add_argument("--no-login-filter", action="store_true", help="Take every user, logged in or not.")
        parser.add_argument("--confirmed-only", action="store_true",
                            help="Only relations the user confirmed (bad_reluser conf = y).")
        parser.add_argument("-o", "--output", help="Target file (default: <dir>/migration.json).")

    def handle(self, *args, **options):
        folder = Path(options["dir"])
        users = self._load(folder / "bad_user.php.json")
        relations = self._load(folder / "bad_reluser.php.json")
        projects = self._load(folder / "bad_projects.php.json")

        now = datetime.now(tz=UTC)
        logins = since = None
        if options["logins"]:
            logins_path = Path(options["logins"])
            if not logins_path.is_file() and not logins_path.is_absolute() and (folder / logins_path).is_file():
                logins_path = folder / logins_path  # a bare file name means the export folder
            rows = self._load(logins_path)
            if rows == users:
                raise CommandError(
                    f"{logins_path} is the user table again, not the login log - bad_usrlog.php on the old "
                    "server exports the wrong table."
                )
            try:
                logins = legacy_users.read_logins(rows, users)
            except ValueError as exc:
                raise CommandError(f"{options['logins']}: {exc}") from None
            since = legacy_users.months_before(now, options["months"])
        elif not options["no_login_filter"]:
            raise CommandError("Give the login export with --logins (or --no-login-filter to take every user).")

        document = legacy_users.build(users, relations, projects, logins=logins, since=since,
                                      confirmed_only=options["confirmed_only"], now=now)
        target = Path(options["output"]) if options["output"] else folder / "migration.json"
        target.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")

        for key, value in document["stats"].items():
            self.stdout.write(f"  {key}: {value}")
        if logins is None:
            self.stdout.write(self.style.WARNING("No login filter - every user with projects is in the file."))
        stats = document["stats"]
        self.stdout.write(self.style.SUCCESS(
            f"{stats.get('users', 0)} users (invited) + {stats.get('contacts', 0)} contacts (no invite) with "
            f"{stats.get('access_rows', 0)} accesses on {stats.get('projects', 0)} projects -> {target}"
        ))

    @staticmethod
    def _load(path: Path):
        if not path.is_file():
            raise CommandError(f"File not found: {path}")
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
        except ValueError as exc:
            raise CommandError(f"{path}: no JSON ({exc})") from None
        if not isinstance(data, list):
            raise CommandError(f"{path}: expected a list of rows")
        return data
