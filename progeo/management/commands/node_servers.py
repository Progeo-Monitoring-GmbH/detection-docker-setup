from django.core.management.base import CommandError
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.helper import node_root
from progeo.management.commands._base import BaseCommand
from progeo.v1.models import ProgeoNode


class Command(BaseCommand):
    help = (
        "Node servers of this root server (docs/specs/node_sync.md). A node\n"
        "registers once with a registration token: the root then creates its\n"
        "account, and the node keeps the account's project data in step and\n"
        "sends its measurements. Run on the root server\n"
        "(PROGEO_CONFIG_IS_ROOT_SERVER=1).\n\n"
        "Examples:\n"
        "  python manage.py node_servers --list\n"
        "  python manage.py node_servers --create --label 'Controller Halle 3'\n"
        "  python manage.py node_servers --create --label 'Controller Halle 3' --valid-days 2\n"
        "  python manage.py node_servers --disable 4\n"
        "  python manage.py node_servers --enable 4"
    )

    def add_arguments(self, parser):
        actions = parser.add_mutually_exclusive_group(required=True)
        actions.add_argument("--list", action="store_true", help="Every node with its account and state.")
        actions.add_argument("--create", action="store_true", help="A new node: prints its registration token once.")
        actions.add_argument("--disable", type=int, metavar="ID", help="Refuse the node from now on.")
        actions.add_argument("--enable", type=int, metavar="ID", help="Accept a disabled node again.")
        parser.add_argument("--label", default="", help="--create: which node, where (shown in --list).")
        parser.add_argument("--valid-days", type=int, default=node_root.REGISTRATION_VALID_DAYS,
                            help=f"--create: days the token can be redeemed (default {node_root.REGISTRATION_VALID_DAYS}).")

    def handle(self, *args, **options):
        if options["list"]:
            return self._list()
        if options["create"]:
            return self._create(options)
        self._set_disabled(options["disable"] or options["enable"], disabled=options["disable"] is not None)
        return None

    def _create(self, options):
        try:
            node, token = node_root.create_registration(options["label"], options["valid_days"])
        except ValueError as exc:
            raise CommandError(f"{exc} Pass it with --label.") from None
        self.stdout.write(self.style.SUCCESS(f"Node {node.pk} ({node.label}) - registration token:"))
        self.stdout.write(f"  {token}")
        self.stdout.write(
            f"  Valid until {node.registration_expires_at:%Y-%m-%d %H:%M}, once. Enter it on the node's setup page "
            "(/setup/node/); it is not shown again."
        )

    def _list(self):
        nodes = ProgeoNode.objects.using(DEFAULT_DB_ALIAS).select_related("account").order_by("id")
        self.stdout.write(f"{'id':>4}  {'label':<30}  {'state':<10}  {'account':<30}  {'last seen':<16}")
        for node in nodes:
            if node.disabled:
                state = "disabled"
            elif node.is_registered:
                state = "registered"
            elif node.registration_expires_at and node.registration_expires_at <= timezone.now():
                state = "expired"
            else:
                state = "pending"
            account = f"{node.account_id} {node.account.name}" if node.account_id else "-"
            seen = f"{node.last_seen_at:%Y-%m-%d %H:%M}" if node.last_seen_at else "never"
            self.stdout.write(f"{node.pk:>4}  {node.label[:30]:<30}  {state:<10}  {account[:30]:<30}  {seen:<16}")

    def _set_disabled(self, node_id, disabled):
        node = ProgeoNode.objects.using(DEFAULT_DB_ALIAS).filter(pk=node_id).first()
        if node is None:
            raise CommandError(f"Node {node_id} not found.")
        node_root.set_disabled(node, disabled)
        self.stdout.write(self.style.SUCCESS(f"Node {node.pk} ({node.label}) {'disabled' if disabled else 'enabled'}."))
