import json
from pathlib import Path

from django.core.management.base import CommandError

from progeo.helper import interface_config
from progeo.management.commands._base import BaseCommand

# bad_owner.php.json field -> DEFAULT_OWNER_SMTP field.
FIELDS = {
    "Host": "server",
    "Port": "port",
    "UserName": "username",
    "PassWord": "password",
    "FromMail": "sender",
    "ClearName": "sender_name",
    "ReplyTo": "reply_to",
    "AddBCC": "bcc",
    "Domain": "domain",
    "Firma": "company",
    "Strasse": "street",
    "PLZ": "postal_code",
    "Ort": "city",
    "Phone": "phone",
}


def owner_values(entry: dict) -> dict:
    """The DEFAULT_OWNER_SMTP fields of one row of the old owner table."""
    values = {target: str(entry.get(source) or "").strip() for source, target in FIELDS.items()}
    try:
        values["port"] = int(values["port"] or 587)
    except ValueError:
        values["port"] = 587
    return values


class Command(BaseCommand):
    help = (
        "Store the white-label owners' SMTP logins and sender data of the old\n"
        "platform (bad_owner.php.json) in the SystemConfig row \"smtp_owners\" -\n"
        "the passwords encrypted (helper/config_secrets.py, INTERFACE_ENCRYPTION_KEY).\n"
        "Running it again updates the owners; owners not in the file stay.\n"
        "Never prints a password. Delete the JSON file afterwards: it holds the\n"
        "passwords in plain text.\n\n"
        "Examples:\n"
        "  python manage.py import_owner_smtp media/setup/migration/bad_owner.php.json --dry-run\n"
        "  python manage.py import_owner_smtp media/setup/migration/bad_owner.php.json"
    )

    def add_arguments(self, parser):
        parser.add_argument("owner_file", help="bad_owner.php.json of the old platform.")
        parser.add_argument("--dry-run", action="store_true", help="Only report what would be stored.")

    def handle(self, *args, **options):
        path = Path(options["owner_file"])
        try:
            rows = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise CommandError(f"{path} not readable: {exc}") from None
        if not isinstance(rows, list):
            raise CommandError(f"{path}: expected a list of owners.")

        dry_run = options["dry_run"]
        prefix = "[dry run] " if dry_run else ""
        existing = interface_config.owner_smtp_configs()
        stored = 0
        for entry in rows:
            owner = str((entry or {}).get("Owner") or "").strip() if isinstance(entry, dict) else ""
            if not owner:
                self.stdout.write(self.style.WARNING(f"skip a row without Owner (ID {entry.get('ID')!r})"
                                                     if isinstance(entry, dict) else "skip a row that is no object"))
                continue
            values = owner_values(entry)
            if not dry_run:
                interface_config.set_owner_smtp_config(owner, values)
            stored += 1
            action = "update" if owner in existing else "add"
            self.stdout.write(
                f"{prefix}{action} {owner}: {values['username'] or '-'} @ {values['server'] or '-'}:{values['port']}, "
                f"from {values['sender'] or '-'}, password {'set' if values['password'] else 'empty'}"
            )
        self.stdout.write(self.style.SUCCESS(f"{prefix}{stored} owner SMTP configs stored (passwords encrypted)."))
        if not dry_run and stored:
            self.stdout.write(self.style.WARNING(f"Delete {path} now - it holds the passwords in plain text."))
