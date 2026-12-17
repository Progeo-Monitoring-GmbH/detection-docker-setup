"""Tokens of the MCP server (progeo/mcp_server/tokens.py, docs/mcp.md).

  python manage.py mcp_token create --user <username or e-mail> [--days 30] [--label anna-laptop]
  python manage.py mcp_token inspect <token>

On the staging server (MCP_TOKEN_SECRET set there). The token is shown once
and stored nowhere; note its id - MCP_REVOKED_TOKEN_IDS revokes it.
"""
from django.conf import settings
from django.contrib.auth.models import User
from django.core.management.base import BaseCommand, CommandError
from django.db.models import Q

from progeo.helper.basics import ilog
from progeo.mcp_server.tokens import TokenError, create_token, read_token, token_user


class Command(BaseCommand):
    help = "Create or inspect tokens of the MCP server (staging)."

    def add_arguments(self, parser):
        sub = parser.add_subparsers(dest="action", required=True)
        create = sub.add_parser("create", help="A new token for a staff user.")
        create.add_argument("--user", required=True, help="Username or e-mail address.")
        create.add_argument("--days", type=int, default=30, help="Lifetime in days (default 30).")
        create.add_argument("--label", default="", help="Shown in the server's log, e.g. the device.")
        inspect = sub.add_parser("inspect", help="Whose token it is, until when, whether it logs in.")
        inspect.add_argument("token")

    def handle(self, *args, **options):
        if not settings.MCP_TOKEN_SECRET:
            raise CommandError("MCP_TOKEN_SECRET is not set (.env of the staging server).")
        if options["action"] == "create":
            self._create(options)
        else:
            self._inspect(options["token"])

    def _create(self, options):
        query = options["user"].strip()
        users = list(User.objects.using("default").filter(Q(username__iexact=query) | Q(email__iexact=query))[:2])
        if len(users) != 1:
            raise CommandError(f"{len(users) or 'No'} users match '{query}'.")
        user = users[0]
        if not (user.is_active and (user.is_staff or user.is_superuser)):
            raise CommandError(f"{user.username} is not an active staff user - the MCP server is for staff.")
        try:
            token, info = create_token(user, options["days"], options["label"])
        except ValueError as exc:
            raise CommandError(str(exc)) from exc
        ilog(f"token {info.token_id} created for {user.username} ({info.label or 'no label'}), "
             f"valid until {info.expires_at:%Y-%m-%d %H:%M} UTC", tag="[MCP]")
        self.stdout.write(f"Token for {user.username}, id {info.token_id}, valid until "
                          f"{info.expires_at:%Y-%m-%d %H:%M} UTC:\n\n{token}\n")
        self.stdout.write("Shown only this once. Revoke: add the id to MCP_REVOKED_TOKEN_IDS, restart 'mcp'.")

    def _inspect(self, raw):
        try:
            info = read_token(raw.strip())
        except TokenError as exc:
            raise CommandError(f"Does not log in: {exc}") from exc
        self.stdout.write(f"id {info.token_id}, user {info.username} (id {info.user_id}), "
                          f"label '{info.label}', valid until {info.expires_at:%Y-%m-%d %H:%M} UTC")
        try:
            token_user(info)
        except TokenError as exc:
            raise CommandError(f"Does not log in: {exc}") from exc
        self.stdout.write("Logs in.")
