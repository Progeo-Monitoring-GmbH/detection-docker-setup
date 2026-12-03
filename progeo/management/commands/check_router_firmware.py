import json

from django.core.management.base import CommandError

from progeo.management.commands._base import BaseCommand


class Command(BaseCommand):
    help = (
        "Check Teltonika for new RutOS firmware of our router models now - what the weekly "
        "check_router_firmware task does (helper/router_firmware.py): a new image is "
        "downloaded into media/firmware/routers/ with a .json describing its channel entry. "
        "The signed routers/channel.json is not changed.\n\n"
        "Examples:\n"
        "  python manage.py check_router_firmware --dry-run\n"
        "  python manage.py check_router_firmware\n"
        "  python manage.py check_router_firmware --track latest --notify"
    )

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="Only show what would be downloaded or deleted.")
        parser.add_argument("--track", choices=["stable", "latest"], default=None,
                            help="Instead of ROUTER_FIRMWARE_TRACK.")
        parser.add_argument("--notify", action="store_true", help="Mail ROUTER_FIRMWARE_NOTIFY like the task does.")
        parser.add_argument("--json", action="store_true", help="Print the summary as JSON.")

    def handle(self, *args, **options):
        from progeo.helper import router_firmware

        try:
            result = router_firmware.check(dry_run=options["dry_run"], track=options["track"])
        except Exception as e:  # the wiki or the network: one line instead of a traceback
            raise CommandError(f"Router firmware check failed: {e}") from e
        if options["notify"] and not options["dry_run"]:
            router_firmware.notify(result)
        if options["json"]:
            self.stdout.write(json.dumps(result, indent=2))
            return

        for rel in result["releases"]:
            self.stdout.write(f"{rel['model']:8} {result['track']:6} {rel['version']}  ({rel['released']})")
        verb = "would download" if options["dry_run"] else "downloaded"
        for name in result["new"]:
            self.stdout.write(self.style.SUCCESS(f"{verb}: {name}"))
        for name in result["present"]:
            self.stdout.write(f"already there: {name}")
        for name in result["pruned"]:
            self.stdout.write(f"{'would delete' if options['dry_run'] else 'deleted'}: {name}")
        for item in result["failed"]:
            self.stdout.write(self.style.ERROR(f"failed: {item}"))
