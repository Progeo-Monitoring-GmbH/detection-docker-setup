import json
from pathlib import Path

from django.contrib.auth.models import User
from django.core.management.base import CommandError
from django.db import transaction

from progeo.helper import account_clusters
from progeo.helper.account_db import DEFAULT_ACCOUNT_ID, is_demo_account
from progeo.management.commands._base import BaseCommand

DB = "default"


class Command(BaseCommand):
    help = (
        "Create the customer accounts of account_clusters.json (build_account_clusters)\n"
        "and move their locations there.\n\n"
        "Per cluster with \"apply\" not false, in one transaction:\n"
        "  - the account (found again by its account_hash, so the command can run\n"
        "    again; a name changed since is kept),\n"
        "  - every location of its projects that is still in --from-account (default:\n"
        "    the ProGeo account) moves to it; locations of other accounts stay and are\n"
        "    reported,\n"
        "  - its former superusers become members of the account (they see all its\n"
        "    locations) and customer admins (they manage its users). They must exist:\n"
        "    run import_users first. Staff are left out.\n"
        "Access rows (single access, notifications) stay as they are.\n\n"
        "Examples:\n"
        "  python manage.py apply_account_clusters media/setup/migration/account_clusters.json --dry-run\n"
        "  python manage.py apply_account_clusters media/setup/migration/account_clusters.json"
    )

    def add_arguments(self, parser):
        parser.add_argument("clusters_file", help="account_clusters.json of build_account_clusters.")
        parser.add_argument("--dry-run", action="store_true", help="Only report what would happen.")
        parser.add_argument("--from-account", type=int, default=DEFAULT_ACCOUNT_ID,
                            help=f"Only locations of this account move (default {DEFAULT_ACCOUNT_ID}).")

    def handle(self, *args, **options):
        from progeo.v1.models import Account

        document = self._read(options["clusters_file"])
        dry_run = options["dry_run"]
        source = Account.objects.using(DB).filter(pk=options["from_account"]).first()
        if source is None:
            raise CommandError(f"Account {options['from_account']} does not exist.")
        if is_demo_account(source):
            raise CommandError("The demo account is no source of customer accounts.")
        prefix = "[dry run] " if dry_run else ""

        totals = {"accounts_created": 0, "moved": 0, "admins": 0}
        for cluster in document["clusters"]:
            if cluster.get("apply") is False:
                self.stdout.write(f"skip {cluster['name']} (apply: false)")
                continue
            with transaction.atomic(using=DB):  # one cluster: all of it or nothing
                result = self._apply(cluster, source, dry_run)
            totals["accounts_created"] += result["created"]
            totals["moved"] += len(result["moved"])
            totals["admins"] += len(result["admins"])
            self._report(cluster, result, prefix)

        if totals["moved"] and not dry_run:
            from progeo.helper.cacher import search_clear_cache

            search_clear_cache("/v1/progeolocation/*")
        self.stdout.write(self.style.SUCCESS(
            f"{prefix}{totals['accounts_created']} accounts created, {totals['moved']} locations moved, "
            f"{totals['admins']} customer admins."
        ))

    def _apply(self, cluster, source, dry_run):
        from progeo.helper.account_members import grant_customer_admin
        from progeo.v1.models import Account, ProgeoLocation

        account_hash = cluster.get("account_hash") or account_clusters.account_hash(cluster["key"])
        account = Account.objects.using(DB).filter(raw_hash=account_hash).first()
        created = account is None
        if created and not dry_run:
            account = Account.objects.using(DB).create(name=cluster["name"][:100], raw_hash=account_hash,
                                                       db_name=DB)
        account_id = account.pk if account else None

        project_ids = sorted({int(project_id) for project_id in cluster["projects"]})
        locations = list(ProgeoLocation.objects.using(DB).filter(project_id__in=project_ids).order_by("pk"))
        found = {location.project_id for location in locations}
        result = {"account": account, "created": created, "moved": [], "already": [], "elsewhere": [],
                  "missing": [pid for pid in project_ids if pid not in found], "admins": [], "no_user": [],
                  "staff": [], "orphans": []}
        for location in locations:
            if account_id is not None and location.account_id == account_id:
                result["already"].append(location.project_id)
            elif location.account_id == source.pk:
                result["moved"].append(location.project_id)
                if not dry_run:
                    location.account_id = account_id
                    location.save(using=DB, update_fields=["account"])
            else:
                result["elsewhere"].append((location.project_id, location.account_id))

        # Merged projects: a moved part whose main location stayed behind (or the
        # other way round) is shown in two accounts - reported, not changed.
        moved_ids = {location.pk for location in locations if location.project_id in result["moved"]}
        for location in locations:
            if location.pk in moved_ids and location.parent_location_id and location.parent_location_id not in moved_ids:
                result["orphans"].append(location.project_id)
        children = ProgeoLocation.objects.using(DB).filter(parent_location_id__in=moved_ids).exclude(pk__in=moved_ids)
        result["orphans"].extend(children.values_list("project_id", flat=True))

        for email in cluster.get("superusers", []):
            users = list(User.objects.using(DB).filter(email__iexact=email.strip())[:2])
            if len(users) != 1:
                result["no_user"].append(email)
                continue
            user = users[0]
            if user.is_staff or user.is_superuser:
                result["staff"].append(email)
                continue
            if not dry_run:
                account.users.add(user)
                grant_customer_admin(user)
            result["admins"].append(email)
        return result

    def _report(self, cluster, result, prefix):
        account = result["account"]
        label = f"#{account.pk}" if account and account.pk else "new"
        self.stdout.write(
            f"{prefix}{cluster['name']} ({label}{', created' if result['created'] else ''}): "
            f"{len(result['moved'])} locations moved, {len(result['already'])} there already; "
            f"customer admins: {', '.join(result['admins']) or '-'}"
        )
        if result["moved"]:
            self.stdout.write(f"    moved projects: {', '.join(str(p) for p in sorted(set(result['moved'])))}")
        if result["elsewhere"]:
            self.stdout.write(self.style.WARNING(
                "    in other accounts, not moved: "
                + ", ".join(f"{pid} (account {aid})" for pid, aid in sorted(result["elsewhere"]))
            ))
        if result["missing"]:
            self.stdout.write(self.style.WARNING(f"    no location for projects: {result['missing']}"))
        if result["orphans"]:
            self.stdout.write(self.style.WARNING(
                f"    merged projects split between accounts (main/part): {sorted(set(result['orphans']))}"
            ))
        if result["no_user"]:
            self.stdout.write(self.style.WARNING(
                f"    superusers without a (unique) user - run import_users first: {', '.join(result['no_user'])}"
            ))
        if result["staff"]:
            self.stdout.write(f"    staff, no customer admin: {', '.join(result['staff'])}")

    @staticmethod
    def _read(path):
        file = Path(path)
        if not file.is_file():
            raise CommandError(f"File not found: {path}")
        try:
            document = json.loads(file.read_text(encoding="utf-8-sig"))
        except ValueError as exc:
            raise CommandError(f"{path}: no JSON ({exc})") from None
        if not isinstance(document, dict) or document.get("version") != account_clusters.FORMAT_VERSION:
            raise CommandError(f"{path}: not an account_clusters.json of version {account_clusters.FORMAT_VERSION}")
        return document
