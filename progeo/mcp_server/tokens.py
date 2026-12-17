"""Bearer tokens of the MCP server: signed, not stored.

The staging databases are replaced by the live dumps every night
(import_live_backup), so a token row would be gone the next morning. A token
is therefore a payload signed with MCP_TOKEN_SECRET (only in the staging
server's .env): token id, user id, username, label, expiry. Every request
still checks the user in the database - active, staff - so a user
deactivated on live loses access with the next import.

Revoking: one token by its id (MCP_REVOKED_TOKEN_IDS), every token by
replacing MCP_TOKEN_SECRET.
"""
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from django.conf import settings
from django.core import signing

PREFIX = "pgmcp_"
SALT = "progeo.mcp_server.token"


@dataclass(frozen=True)
class TokenInfo:
    token_id: str
    user_id: int
    username: str
    label: str
    expires_at: datetime


class TokenError(Exception):
    """Why a token does not log in - logged, never sent to the client."""


def create_token(user, days: int, label: str = "") -> tuple[str, TokenInfo]:
    """(token, info) for `user`, valid `days` days (1..MCP_TOKEN_MAX_DAYS)."""
    if not settings.MCP_TOKEN_SECRET:
        raise ValueError("MCP_TOKEN_SECRET is not set")
    if not 1 <= days <= settings.MCP_TOKEN_MAX_DAYS:
        raise ValueError(f"days must be between 1 and {settings.MCP_TOKEN_MAX_DAYS} (MCP_TOKEN_MAX_DAYS)")
    expires_at = datetime.now(UTC).replace(microsecond=0) + timedelta(days=days)
    info = TokenInfo(secrets.token_hex(6), user.pk, user.username, label[:60], expires_at)
    payload = {"jti": info.token_id, "uid": info.user_id, "usr": info.username, "lbl": info.label,
               "exp": int(expires_at.timestamp())}
    return PREFIX + signing.dumps(payload, key=settings.MCP_TOKEN_SECRET, salt=SALT), info


def read_token(raw: str, now: datetime | None = None) -> TokenInfo:
    """The checked payload of `raw` - signature, expiry, revocation; no
    database access. Raises TokenError."""
    if not settings.MCP_TOKEN_SECRET:
        raise TokenError("MCP_TOKEN_SECRET is not set")
    if not raw or not raw.startswith(PREFIX):
        raise TokenError("no MCP token")
    try:
        payload = signing.loads(raw[len(PREFIX):], key=settings.MCP_TOKEN_SECRET, salt=SALT)
        info = TokenInfo(str(payload["jti"]), int(payload["uid"]), str(payload["usr"]), str(payload.get("lbl", "")),
                         datetime.fromtimestamp(int(payload["exp"]), UTC))
    except (signing.BadSignature, KeyError, TypeError, ValueError) as exc:
        raise TokenError("bad signature or payload") from exc
    if info.expires_at <= (now or datetime.now(UTC)):
        raise TokenError(f"token {info.token_id} expired")
    if info.token_id in settings.MCP_REVOKED_TOKEN_IDS:
        raise TokenError(f"token {info.token_id} revoked")
    return info


def token_user(info: TokenInfo):
    """The active staff user `info` names (id and username must both match:
    the ids come from live's database), else TokenError."""
    from django.contrib.auth.models import User

    from progeo.helper.location_access import is_staff_admin

    user = User.objects.using("default").filter(pk=info.user_id, username=info.username, is_active=True).first()
    if user is None:
        raise TokenError(f"token {info.token_id}: user {info.username} not found or inactive")
    # Stage 1 is for colleagues only - customers would get the same views,
    # but their agents are not what this server is for (docs/mcp.md).
    if not is_staff_admin(user):
        raise TokenError(f"token {info.token_id}: user {info.username} is not staff")
    return user


def authenticate(raw: str):
    """(user, info) of a valid token, else TokenError."""
    info = read_token(raw)
    return token_user(info), info
