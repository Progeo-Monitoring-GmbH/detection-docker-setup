import csv
import io
import json
from collections import Counter, defaultdict
from pathlib import Path

from django.core.management.base import CommandError
from django.db import transaction

from progeo.helper.project_dbs import release_project_connections
from progeo.helper.user_provisioning import grant_project_access_bulk, parse_project_ids, provision_user
from progeo.management.commands._base import BaseCommand

COLUMNS = ("email", "first_name", "last_name", "project_ids")
DB = "default"
CHUNK = 50  # users per transaction in step 1


def _ids(project_ids) -> str:
    return ", ".join(str(project_id) for project_id in project_ids) or "-"


class _Semicolon(csv.excel):
    delimiter = ";"


class Command(BaseCommand):
    help = (
        "Import customer users of the old platform from a CSV file, or from the\n"
        "migration.json of build_migration_json.\n\n"
        "Columns (header row, ';' or ',' separated): email, first_name, last_name,\n"
        "project_ids (several separated by spaces, or by ',' inside quotes).\n\n"
        "Per row the user with that address is created if missing - no usable\n"
        "password, the default module permissions, no staff rights - and gets\n"
        "single access to every location of the given projects (helper/\n"
        "user_provisioning.py). Existing users only get the access they lack, so\n"
        "the import can run again. Unknown project numbers are reported.\n\n"
        "migration.json (*.json) carries per project the notification settings of\n"
        "the old platform (transport / type of the new access rows; --notify-alarms\n"
        "is ignored for it) and the mobile number and language of the profile.\n"
        "Its users with \"invite\": false (mail contacts of the old platform) are\n"
        "created but never queued for the info mail.\n\n"
        "At the end the affected project numbers are listed (new access, access\n"
        "already there, unknown) - --project-list writes them to a CSV file.\n\n"
        "--invite queues every user created in this run for the one-time\n"
        "migration campaign (manage.py migration_invites): the info mail with a\n"
        "link to set the password. It goes out while MIGRATION_INVITES_ENABLED is\n"
        "on, in hourly batches. Later single invites: staff user admin,\n"
        "\"Einladung senden\".\n\n"
        "Examples:\n"
        "  python manage.py import_users users.csv --dry-run\n"
        "  python manage.py import_users users.csv --invite\n"
        "  python manage.py import_users users.csv --invite --notify-alarms\n"
        "  python manage.py import_users media/setup/migration/migration.json --dry-run"
    )

    def add_arguments(self, parser):
        parser.add_argument("csv_file", help="CSV file or migration.json with the users (see above).")
        parser.add_argument("--dry-run", action="store_true", help="Only report what would happen.")
        parser.add_argument("--invite", action="store_true",
                            help="Queue new users for the migration info mail (manage.py migration_invites).")
        parser.add_argument(
            "--notify-alarms", action="store_true",
            help="New access rows send alarm mails (default: silent - set in the Rechte tab).",
        )
        parser.add_argument(
            "--project-list", metavar="CSV",
            help="Also write the affected project numbers to this CSV file "
                 "(project_id;status;new_access;had_access - status found / unknown).",
        )

    def handle(self, *args, **options):
        rows = self._read(options["csv_file"])
        dry_run = options["dry_run"]

        created, updated, failed, missing = [], [], [], set()
        to_invite = []
        # {project_id: {"granted": n, "existing": n}} - the projects to check afterwards.
        affected = defaultdict(Counter)

        # Step 1, "default" only: the users, profiles and permissions - CHUNK rows
        # per transaction, so the copy of the new users into every project
        # database (project_db_signals, celery) is one task per chunk, not one
        # per user (each touching ~1000 databases).
        provisioned = []
        for start in range(0, len(rows), CHUNK):
            with transaction.atomic(using=DB):
                for label, row in rows[start:start + CHUNK]:
                    try:
                        project_ids = parse_project_ids(row.get("project_ids"))
                        result = provision_user(
                            row.get("email"), row.get("first_name"), row.get("last_name"), (),
                            dry_run=dry_run, mobile=row.get("mobile"), language=row.get("language"),
                        )
                    except ValueError as exc:
                        failed.append((label, str(exc)))
                        self.stdout.write(self.style.ERROR(f"{label}: {exc}"))
                        continue
                    provisioned.append((label, row, result, project_ids))

        # Step 2, the project databases: every one visited once for all users.
        grants = grant_project_access_bulk(
            [(result["user"], project_ids, row.get("rules")) for _label, row, result, project_ids in provisioned],
            notify=options["notify_alarms"], dry_run=dry_run,
        )
        release_project_connections()

        for (label, row, result, _project_ids), projects in zip(provisioned, grants, strict=True):
            missing.update(projects["missing"])
            for key in ("granted", "existing"):
                for project_id in projects[key]:
                    affected[project_id][key] += 1
            (created if result["created"] else updated).append(result["user"])
            # CSV: the users created in this run. migration.json says it per user
            # ("invite": true) - also for users an earlier, interrupted run created;
            # the queue skips users with a password or an invite already.
            if row.get("invite") is True or (result["created"] and row.get("invite", True)):
                to_invite.append(result["user"])
            self.stdout.write(
                f"{label}: {'new ' if result['created'] else ''}"
                f"{'' if row.get('invite', True) else '(no invite) '}{result['user'].email} - "
                f"granted {projects['granted'] or '-'}, had {projects['existing'] or '-'}"
                + (self.style.WARNING(f", unknown projects {projects['missing']}") if projects["missing"] else "")
            )

        prefix = "[dry run] " if dry_run else ""
        self.stdout.write(self.style.SUCCESS(
            f"{prefix}{len(created)} users created, {len(updated)} existing updated, {len(failed)} rows failed."
        ))
        self._report_projects(affected, missing, options.get("project_list"), prefix)

        if options["invite"]:
            if dry_run:
                self.stdout.write(f"[dry run] {len(to_invite)} users would be queued for the migration info mail.")
            else:
                self._invite(to_invite)
            not_invited = sum(1 for user in created if user not in to_invite)
            if not_invited:
                self.stdout.write(f"{not_invited} new users are not invited (invite: false).")

    def _report_projects(self, affected, missing, path, prefix):
        """The project numbers of this run - with new access, with access only
        already there, unknown - on screen and, with --project-list, as CSV."""
        granted = sorted(pid for pid, counts in affected.items() if counts["granted"])
        existing = sorted(pid for pid, counts in affected.items() if not counts["granted"])
        self.stdout.write(f"{prefix}Projects with new access ({len(granted)}): {_ids(granted)}")
        if existing:
            self.stdout.write(f"Projects with access already there ({len(existing)}): {_ids(existing)}")
        if missing:
            self.stdout.write(self.style.WARNING(f"Unknown project numbers: {sorted(missing)}"))
        if not path:
            return
        with Path(path).open("w", encoding="utf-8", newline="") as handle:
            writer = csv.writer(handle, delimiter=";")
            writer.writerow(["project_id", "status", "new_access", "had_access"])
            for project_id in sorted(set(affected) | set(missing)):
                counts = affected.get(project_id, Counter())
                writer.writerow([project_id, "unknown" if project_id in missing else "found",
                                 counts["granted"], counts["existing"]])
        self.stdout.write(f"Project list -> {path}")

    def _read(self, path):
        file = Path(path)
        if not file.is_file():
            raise CommandError(f"File not found: {path}")
        text = file.read_text(encoding="utf-8-sig")
        if file.suffix.lower() == ".json":
            return self._read_json(path, text)
        try:
            dialect = csv.Sniffer().sniff(text.splitlines()[0] if text else "", delimiters=";,")
        except csv.Error:
            dialect = _Semicolon
        reader = csv.DictReader(io.StringIO(text), dialect=dialect)
        header = [str(name or "").strip().lower() for name in reader.fieldnames or []]
        if "email" not in header:
            raise CommandError(f"The header needs at least 'email' (columns: {', '.join(COLUMNS)}).")
        reader.fieldnames = header
        # Line numbers as in the file (header = line 1).
        return [(f"line {number}", row) for number, row in enumerate(reader, start=2)
                if any((value or "").strip() for value in row.values())]

    @staticmethod
    def _read_json(path, text):
        """The users of a migration.json (helper/legacy_users.py) as import rows:
        per user the project numbers and {project_id: (transport, type)}."""
        from progeo.helper.legacy_users import FORMAT_VERSION

        try:
            document = json.loads(text)
        except ValueError as exc:
            raise CommandError(f"{path}: no JSON ({exc})") from None
        if not isinstance(document, dict) or document.get("version") != FORMAT_VERSION:
            raise CommandError(f"{path}: not a migration.json of version {FORMAT_VERSION} (build_migration_json)")
        rows = []
        for user in document.get("users") or []:
            access = user.get("access") or []
            rows.append((f"user {user.get('legacy_id') or user.get('email')}", {
                "email": user.get("email"),
                "first_name": user.get("first_name"),
                "last_name": user.get("last_name"),
                "project_ids": [entry["project_id"] for entry in access],
                "rules": {int(entry["project_id"]): (int(entry.get("transport") or 0), int(entry.get("type") or 0))
                          for entry in access},
                "mobile": user.get("mobile"),
                "language": user.get("language"),
                "invite": user.get("invite", True) is not False,
            }))
        return rows

    def _invite(self, users):
        from progeo.helper import migration_invites

        result = migration_invites.queue(users)
        skipped = ", ".join(f"{reason}: {count}" for reason, count in sorted(result["skipped"].items())) or "none"
        self.stdout.write(self.style.SUCCESS(
            f"{result['queued']} users queued for the migration info mail (skipped: {skipped})."
        ))
        if not migration_invites.enabled():
            self.stdout.write(self.style.WARNING(
                "MIGRATION_INVITES_ENABLED is off - nothing goes out until it is switched on "
                "(see manage.py migration_invites --help)."
            ))
