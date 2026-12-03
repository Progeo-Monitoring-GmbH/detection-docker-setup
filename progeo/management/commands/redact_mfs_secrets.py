from django.db import DEFAULT_DB_ALIAS, transaction

from progeo.helper.mfs_log import SECRET_KEYS, without_secrets
from progeo.management.commands._base import BaseCommand
from progeo.v1.models import MfSLog

BATCH = 500


class Command(BaseCommand):
    help = (
        "Removes secrets from the MfS log written before helper/mfs_log.py\n"
        "left them out: the keys " + ", ".join(SECRET_KEYS) + ".\n"
        "Above all \"signed\" of provision/confirm: the signed provisioning plan,\n"
        "readable base64 JSON with the Wi-Fi and router passwords and the device\n"
        "token. Only those keys go, the rest of each entry stays. Idempotent.\n\n"
        "Examples:\n"
        "  python manage.py redact_mfs_secrets --dry-run\n"
        "  python manage.py redact_mfs_secrets"
    )

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="Count, change nothing.")

    def handle(self, *args, **options):
        rows = MfSLog.objects.using(DEFAULT_DB_ALIAS).filter(data__has_any_keys=list(SECRET_KEYS))
        if options["dry_run"]:
            self.stdout.write(f"Would redact {rows.count()} MfS log entr(y/ies).")
            return
        done = 0
        while True:
            # The redacted rows drop out of the filter: always the first batch.
            with transaction.atomic(using=DEFAULT_DB_ALIAS):
                batch = list(rows.order_by("pk").select_for_update()[:BATCH])
                if not batch:
                    break
                for row in batch:
                    row.data = without_secrets(row.data)
                MfSLog.objects.using(DEFAULT_DB_ALIAS).bulk_update(batch, ["data"])
            done += len(batch)
        self.stdout.write(self.style.SUCCESS(f"Redacted {done} MfS log entr(y/ies)."))
