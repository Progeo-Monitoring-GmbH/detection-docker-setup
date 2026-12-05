import json
from pathlib import Path

from django.conf import settings
from django.core.management.base import CommandError

from progeo.helper import account_clusters
from progeo.management.commands._base import BaseCommand

DEFAULT_DIR = Path(settings.BASE_DIR) / "media" / "setup" / "migration"


class Command(BaseCommand):
    help = (
        "Propose customer accounts for the migration: projects that belong\n"
        "together (email domain, former superusers, white-label owner, customer\n"
        "name, manager - helper/account_clusters.py) -> account_clusters.json.\n"
        "Reads migration.json (build_migration_json), bad_projects.php.json and\n"
        "bad_user.php.json from --dir; touches no database.\n\n"
        "Check and edit the file (name, \"apply\": false, projects, superusers),\n"
        "then: python manage.py apply_account_clusters account_clusters.json --dry-run\n\n"
        "Examples:\n"
        "  python manage.py build_account_clusters\n"
        "  python manage.py build_account_clusters --min-projects 10 --split DFH --split Rubner"
    )

    def add_arguments(self, parser):
        parser.add_argument("--dir", default=str(DEFAULT_DIR), help="Folder with migration.json and the exports.")
        parser.add_argument("--min-projects", type=int, default=5, help="Smallest cluster (default 5).")
        parser.add_argument("--split", action="append",
                            help="Cluster to divide by project manager (repeatable; default: DFH).")
        parser.add_argument("-o", "--output", help="Target file (default: <dir>/account_clusters.json).")

    def handle(self, *args, **options):
        folder = Path(options["dir"])
        migration = self._load(folder / "migration.json")
        if not isinstance(migration, dict) or "users" not in migration:
            raise CommandError(f"{folder / 'migration.json'}: not a migration.json (build_migration_json)")
        projects = self._load(folder / "bad_projects.php.json")
        legacy_users = self._load(folder / "bad_user.php.json")

        document = account_clusters.build(
            migration, projects, legacy_users, min_projects=options["min_projects"],
            split=tuple(options["split"] or ("DFH",)),
        )
        target = Path(options["output"]) if options["output"] else folder / "account_clusters.json"
        target.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")

        for cluster in document["clusters"]:
            self.stdout.write(
                f"  {len(cluster['projects']):4} projects  {cluster['name'][:45]:45}  "
                f"superusers {len(cluster['superusers'])}  ({cluster['signal']})"
            )
        summary = document["summary"]
        if summary["superusers_without_cluster"]:
            self.stdout.write(self.style.WARNING(
                f"Former superusers without a cluster (no customer admin): "
                f"{', '.join(summary['superusers_without_cluster'])}"
            ))
        self.stdout.write(self.style.SUCCESS(
            f"{summary['clusters']} clusters with {summary['projects_in_clusters']} of "
            f"{summary['projects_total']} projects, {summary['superusers']} superusers -> {target}"
        ))

    @staticmethod
    def _load(path: Path):
        if not path.is_file():
            raise CommandError(f"File not found: {path}")
        try:
            return json.loads(path.read_text(encoding="utf-8-sig"))
        except ValueError as exc:
            raise CommandError(f"{path}: no JSON ({exc})") from None
