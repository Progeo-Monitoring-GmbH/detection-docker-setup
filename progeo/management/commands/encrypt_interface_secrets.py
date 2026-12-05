from progeo.helper import interface_config
from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Encrypt the interface config's secrets still stored in plain text (saved\n"
        "before the encryption): SMTP/Esendex passwords, messenger tokens, the\n"
        "owners' SMTP passwords. Encrypted ones stay as they are - running it\n"
        "twice is safe. Dry run without --apply. Never prints a secret."
    )

    def add_arguments(self, parser):
        parser.add_argument("--apply", action="store_true", help="write (default: only count)")

    def handle(self, *args, **options):
        counts = interface_config.encrypt_stored_secrets(apply=options["apply"])
        verb = "encrypted" if options["apply"] else "to encrypt"
        self.stdout.write(f"Interface secrets - {verb}: {counts['encrypted']}, already encrypted: "
                          f"{counts['current']}, empty: {counts['empty']}")
        if not options["apply"]:
            self.stdout.write(self.style.WARNING("Dry run - nothing written. Run with --apply."))
