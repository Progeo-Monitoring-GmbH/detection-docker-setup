"""Verify the audit log of the password manager (progeo/vault/audit.py):
every entry's HMAC and its link to the entry before.

    python manage.py vault_audit_verify
    python manage.py vault_audit_verify --old-keys-file /root/old_audit_keys.txt

Exit code 1 and the first broken entry when the log was changed. The head
that is printed is the hash of the last entry: note it elsewhere - a chain
shows changed, removed and reordered entries, not a cut-off end.

--old-keys-file: earlier values of VAULT_AUDIT_KEY (or SECRET_KEY, without
it), one per line - for the entries written before the key was changed."""

from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from progeo.vault import audit


class Command(BaseCommand):
    help = "Verify the hash chain of the password manager's audit log."

    def add_arguments(self, parser):
        parser.add_argument("--old-keys-file", help="file with earlier audit keys, one per line")

    def handle(self, *args, **options):
        old = []
        if options["old_keys_file"]:
            try:
                old = [line.strip() for line in Path(options["old_keys_file"]).read_text(encoding="utf-8").splitlines()
                       if line.strip()]
            except OSError as error:
                raise CommandError(f"--old-keys-file: {error.strerror}") from None
        result = audit.verify(old_secrets=old)
        if not result.ok:
            raise CommandError(f"Audit log broken at entry {result.broken_at}: {result.reason} "
                               f"({result.entries - 1} entries before it verify, head {result.head}).")
        self.stdout.write(self.style.SUCCESS(f"Audit log intact: {result.entries} entries, head {result.head}"))
