import json
from collections import Counter
from pathlib import Path

from django.contrib.auth.models import User
from django.core.management.base import CommandError

from progeo.helper import interface_config, smtp_servers
from progeo.management.commands._base import BaseCommand


def _load(path):
    try:
        rows = json.loads(Path(path).read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError) as exc:
        raise CommandError(f"{path} not readable: {exc}") from None
    if not isinstance(rows, list):
        raise CommandError(f"{path}: expected a list.")
    return [row for row in rows if isinstance(row, dict)]


class Command(BaseCommand):
    help = (
        "Assign the projects and users of the old platform to their white-label\n"
        "owner's SMTP server (import_owner_smtp first): the \"owner\" of\n"
        "bad_projects.php.json (by project number) and of bad_user.php.json (by\n"
        "address - only users that exist here). Owners in --skip (default:\n"
        "progeo - the main server sends for them) and owners without a stored\n"
        "SMTP config are left out. Existing assignments of other projects/users\n"
        "stay. Project numbers without a location yet are assigned too (they\n"
        "count once the location exists).\n\n"
        "Examples:\n"
        "  python manage.py assign_owner_smtp --projects media/setup/migration/bad_projects.php.json \\\n"
        "      --users media/setup/migration/bad_user.php.json --dry-run"
    )

    def add_arguments(self, parser):
        parser.add_argument("--projects", help="bad_projects.php.json of the old platform.")
        parser.add_argument("--users", help="bad_user.php.json of the old platform.")
        parser.add_argument("--skip", nargs="*", default=["progeo"],
                            help="Owners the main server sends for (default: progeo).")
        parser.add_argument("--dry-run", action="store_true", help="Only report what would be assigned.")

    def handle(self, *args, **options):
        if not options["projects"] and not options["users"]:
            raise CommandError("Give --projects and/or --users.")
        known = set(interface_config.owner_smtp_configs())
        if not known:
            raise CommandError("No owner SMTP configs stored - run import_owner_smtp first.")
        skip = set(options["skip"] or [])
        prefix = "[dry run] " if options["dry_run"] else ""
        ignored = Counter()

        def owner_of(row):
            owner = str(row.get("owner") or "").strip()
            if not owner or owner in skip:
                return None
            if owner not in known:
                ignored[owner] += 1
                return None
            return owner

        projects = {}
        if options["projects"]:
            from progeo.v1.models import ProgeoLocation

            for row in _load(options["projects"]):
                number = str(row.get("project_ID") or "").strip()
                owner = owner_of(row)
                if owner and number.isdigit():
                    projects[number] = owner
            existing = set(ProgeoLocation.objects.filter(project_id__in=[int(n) for n in projects])
                           .values_list("project_id", flat=True))
            for owner, count in sorted(Counter(projects.values()).items()):
                with_location = sum(1 for n, o in projects.items() if o == owner and int(n) in existing)
                self.stdout.write(f"{prefix}{owner}: {count} projects ({with_location} with a location)")

        users = {}
        if options["users"]:
            wanted = {}
            for row in _load(options["users"]):
                owner = owner_of(row)
                email = str(row.get("email") or "").strip().lower()
                if owner and email:
                    wanted[email] = owner
            missing = 0
            for email, owner in sorted(wanted.items()):
                pks = list(User.objects.filter(email__iexact=email).values_list("pk", flat=True))
                if not pks:
                    missing += 1
                for pk in pks:
                    users[str(pk)] = owner
            for owner, count in sorted(Counter(users.values()).items()):
                self.stdout.write(f"{prefix}{owner}: {count} users")
            if missing:
                self.stdout.write(f"{prefix}{missing} owner users not here (yet) - skipped")

        for owner, count in sorted(ignored.items()):
            self.stdout.write(self.style.WARNING(f"owner {owner!r} has no SMTP config - {count} rows left out"))
        if not options["dry_run"]:
            smtp_servers.set_routing(projects=projects or None, users=users or None)
        self.stdout.write(self.style.SUCCESS(
            f"{prefix}{len(projects)} projects and {len(users)} users assigned to an owner's SMTP server."))
