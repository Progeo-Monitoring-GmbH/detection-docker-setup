from django.core.management.base import CommandError

from progeo.helper import site_photos
from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Load the site photos (Baustellenfotos) from Airtable - the documents of\n"
        "Dokumententyp \"Fotos\" whose file is an image - into ProgeoSitePhoto\n"
        "(files under MEDIA_ROOT/site_photos/, see progeo/helper/site_photos.py).\n"
        "Repeatable: photos already here are only loaded again when their file\n"
        "changed in Airtable or is missing here; the others get their metadata updated.\n"
        "Photos Airtable only links on SharePoint (no \"Anlage\") cannot be loaded.\n\n"
        "Examples:\n"
        "  python manage.py site_photos --dry-run           # what would be loaded\n"
        "  python manage.py site_photos                     # load the missing photos\n"
        "  python manage.py site_photos --project 7079 5858 # only these projects\n"
        "  python manage.py site_photos --refresh           # every file again\n"
        "  python manage.py site_photos --prune             # also delete photos gone from Airtable\n"
    )

    def add_arguments(self, parser):
        parser.add_argument("--project", type=int, nargs="+", help="Only these project numbers.")
        parser.add_argument("--refresh", action="store_true", help="Load every file again.")
        parser.add_argument("--prune", action="store_true",
                            help="Delete the photos no longer in Airtable (of --project, if given).")
        parser.add_argument("--dry-run", action="store_true", help="Only count, load and change nothing.")
        parser.add_argument("--limit", type=int, help="Load at most this many files.")
        parser.add_argument("--errors", action="store_true", help="List every photo that could not be loaded.")

    def handle(self, *args, **options):
        def log(message):
            self.stdout.write(message)

        try:
            stats = site_photos.sync(projects=options["project"], refresh=options["refresh"],
                                     prune=options["prune"], dry_run=options["dry_run"],
                                     limit=options["limit"], log=log)
        except site_photos.SitePhotoError as exc:
            raise CommandError(str(exc)) from None

        errors = stats.pop("errors")
        if options["errors"]:
            for record_id, name, reason in errors:
                self.stdout.write(f"  {record_id}  {name}: {reason}")
        prefix = "[dry run] would load" if options["dry_run"] else "loaded"
        summary = (f"{prefix} {stats['loaded']}, metadata updated {stats['updated']}, "
                   f"unchanged {stats['unchanged']}, without file in Airtable {stats['no_file']}, "
                   f"failed {stats['failed']}, pruned {stats['pruned']}, "
                   f"not an image {stats['skipped_not_image']}, over --limit {stats['skipped_limit']}")
        style = self.style.WARNING if stats["failed"] else self.style.SUCCESS
        self.stdout.write(style(summary))
        if errors and not options["errors"]:
            self.stdout.write("  --errors lists the photos that could not be loaded")
