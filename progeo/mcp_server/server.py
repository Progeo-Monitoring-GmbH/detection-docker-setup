"""The MCP server: Streamable HTTP on /mcp, stateless, JSON answers.

TokenAuthMiddleware checks the bearer token (tokens.py) before the MCP SDK
sees the request and puts the caller into the ASGI scope; every tool reads
it from there - not from a context variable, which a task of the SDK could
outlive. The tools run in a small thread pool: Django's ORM is synchronous.
Every call is logged (user, token, tool, arguments, outcome) with the tag
[MCP] - backend log, Loki.

Started by `python -m progeo.mcp_server` (__main__.py).
"""
import asyncio
import json
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import partial
from typing import Annotated, Any

from django.conf import settings
from django.db import close_old_connections
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.server.transport_security import TransportSecuritySettings
from mcp.types import ToolAnnotations
from pydantic import Field

from progeo.helper.basics import elog, ilog, wlog
from progeo.mcp_server import tools
from progeo.mcp_server.tokens import TokenError, TokenInfo, authenticate

SCOPE_KEY = "progeo.mcp_caller"
# Threads for the blocking tool calls - each keeps its own database
# connections, so few: a handful of agents at a time is what staging sees.
WORKERS = 4
_executor = ThreadPoolExecutor(max_workers=WORKERS, thread_name_prefix="mcp")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, idempotentHint=True, openWorldHint=False)
# The tools answer JSON text; structured_output=False keeps the SDK from
# sending it a second time as structuredContent (twice the agent's tokens).

INSTRUCTIONS = """\
ProGeo monitoring portal (leak detection in flat roofs and other sealings), STAGING server.
The data is a copy of the live databases from last night - not live, and read-only here.
You act as the token's user and see exactly what they see in the portal.

Vocabulary: a location (Standort/Projekt) has a project number (project_id) and a database id
(location_id); devices (smartex dm, mx-va, io, ...) send measurements; an alarm is a sensor above
its threshold. Start with list_locations(search=...) or get_location_by_project(project_id),
then use the location_id with the other tools. Times are ISO-8601.
"""


@dataclass(frozen=True)
class Caller:
    user: Any
    token: TokenInfo


def _in_worker(fn, *args, **kwargs):
    # Like a request's start and end (request_started/finished): this
    # thread's connections past CONN_MAX_AGE or broken are dropped, not reused.
    close_old_connections()
    try:
        return fn(*args, **kwargs)
    finally:
        close_old_connections()


async def _blocking(fn, *args, **kwargs):
    return await asyncio.get_running_loop().run_in_executor(_executor, partial(_in_worker, fn, *args, **kwargs))


# -- authentication -----------------------------------------------------------

class TokenAuthMiddleware:
    """401 without a valid MCP token; else the Caller in scope[SCOPE_KEY]."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":  # lifespan
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        header = headers.get(b"authorization", b"").decode("latin-1")
        raw = header[7:].strip() if header[:7].lower() == "bearer " else ""
        try:
            user, info = await _blocking(authenticate, raw)
        except TokenError as exc:
            client = headers.get(b"x-real-ip", b"").decode("latin-1") or (scope.get("client") or ("?",))[0]
            wlog(f"refused from {client}: {exc}", tag="[MCP]")
            await _unauthorized(send)
            return
        scope[SCOPE_KEY] = Caller(user, info)
        await self.app(scope, receive, send)


async def _unauthorized(send):
    body = json.dumps({"error": "invalid_token",
                       "error_description": "Missing, invalid, expired or revoked ProGeo MCP token."}).encode()
    await send({"type": "http.response.start", "status": 401, "headers": [
        (b"content-type", b"application/json"),
        (b"content-length", str(len(body)).encode()),
        (b"www-authenticate", b'Bearer realm="ProGeo MCP", error="invalid_token"'),
    ]})
    await send({"type": "http.response.body", "body": body})


# -- tool calls -----------------------------------------------------------------

def _caller(ctx: Context) -> Caller:
    request = ctx.request_context.request
    caller = request.scope.get(SCOPE_KEY) if request is not None else None
    if caller is None:  # the middleware always sets it - never answer without
        raise ToolError("not authenticated")
    return caller


def as_text(data) -> str:
    """Compact JSON for the agent, cut at MCP_MAX_RESULT_CHARS."""
    text = json.dumps(data, ensure_ascii=False, default=str, separators=(",", ":"))
    limit = settings.MCP_MAX_RESULT_CHARS
    if len(text) > limit:
        text = text[:limit] + f'... [cut: {len(text)} characters in all - narrow the request (limit, days, search)]'
    return text


async def _run(ctx: Context, name: str, fn, **arguments) -> str:
    caller = _caller(ctx)
    who = f"{caller.user.username} (token {caller.token.token_id}{' ' + caller.token.label if caller.token.label else ''})"
    shown = json.dumps(arguments, default=str, ensure_ascii=False)
    started = time.monotonic()
    try:
        data = await _blocking(fn, caller.user, **arguments)
    except tools.ToolFailed as exc:
        wlog(f"{who} {name} {shown} -> {exc}", tag="[MCP]")
        raise ToolError(str(exc)) from exc
    except Exception as exc:
        elog(f"{who} {name} {shown} -> {exc!r}\n{traceback.format_exc()}", tag="[MCP]")
        raise ToolError("Internal error - logged on the server.") from exc
    text = as_text(data)
    ilog(f"{who} {name} {shown} -> ok, {len(text)} chars, {int((time.monotonic() - started) * 1000)} ms", tag="[MCP]")
    return text


LocationId = Annotated[int, Field(description="Database id of the location (from list_locations: id).")]


def build_server() -> MCPServer:
    server = MCPServer(name="progeo-staging", title="ProGeo (staging)", instructions=INSTRUCTIONS)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def whoami(ctx: Context) -> str:
        """The portal user this token acts as (username, staff/superuser)."""
        return await _run(ctx, "whoami", tools.whoami)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def list_locations(
        ctx: Context,
        search: Annotated[str | None, Field(description="Part of name, city, address, PLZ, manager or "
                                                        "project number; case is ignored.")] = None,
        limit: Annotated[int, Field(ge=1, le=500)] = 50,
    ) -> str:
        """Locations (projects) the user sees: id, project_id, name, address, manager, project type.
        `total` counts all matches, `locations` holds at most `limit`."""
        return await _run(ctx, "list_locations", tools.list_locations, search=search, limit=limit)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def get_location(ctx: Context, location_id: LocationId) -> str:
        """Everything the portal shows about one location: address, contacts, settings, device kinds,
        first measurement."""
        return await _run(ctx, "get_location", tools.get_location, location_id=location_id)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def get_location_by_project(
        ctx: Context, project_id: Annotated[int, Field(description="ProGeo project number.")],
    ) -> str:
        """Like get_location, found by the project number (several locations can share one -
        this is its main location)."""
        return await _run(ctx, "get_location_by_project", tools.get_location_by_project, project_id=project_id)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def location_devices(ctx: Context, location_id: LocationId) -> str:
        """The devices of a location: id, model/hardware, MAC/IMEI, name, product, settings."""
        return await _run(ctx, "location_devices", tools.location_devices, location_id=location_id)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def location_measurements(
        ctx: Context,
        location_id: LocationId,
        device_id: Annotated[int | None, Field(description="One leak device of the location; default: "
                                                           "the one that measured last.")] = None,
        days: Annotated[int | None, Field(ge=1, le=3650, description="Spread `limit` measurements over "
                                                                    "the last `days` days.")] = None,
        to: Annotated[str | None, Field(description="With days: the window ends here (ISO-8601) "
                                                     "instead of now.")] = None,
        limit: Annotated[int, Field(ge=1, le=300)] = 20,
    ) -> str:
        """Leak measurements (sensor values) of one device of a location, newest first, plus the
        location's leak devices and offline spans. Measurements carry many values - keep limit small."""
        return await _run(ctx, "location_measurements", tools.location_measurements, location_id=location_id,
                          device_id=device_id, days=days, to=to, limit=limit)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def location_measurement_range(ctx: Context, location_id: LocationId) -> str:
        """Oldest and newest measurement time and the number of measurements of a location."""
        return await _run(ctx, "location_measurement_range", tools.location_measurement_range,
                          location_id=location_id)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def location_timeline(
        ctx: Context, location_id: LocationId, days: Annotated[int, Field(ge=1, le=365)] = 30,
    ) -> str:
        """Notification history of a location: e-mails, SMS, messenger messages and alarm events
        (triggered/acknowledged/resolved), newest first."""
        return await _run(ctx, "location_timeline", tools.location_timeline, location_id=location_id, days=days)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def active_alarms(
        ctx: Context,
        location_id: Annotated[int | None, Field(description="Only this location's alarms.")] = None,
    ) -> str:
        """Alarms that are still active (not normalized), newest first, with device and location."""
        return await _run(ctx, "active_alarms", tools.active_alarms, location_id=location_id)

    @server.tool(annotations=READ_ONLY, structured_output=False)
    async def alarm_summary(
        ctx: Context,
        location_ids: Annotated[list[int] | None, Field(description="Only these locations.")] = None,
        days: Annotated[int | None, Field(ge=1, le=365, description="Window; default as in the portal.")] = None,
    ) -> str:
        """Alarm cases per location: `count` sensors with alarms in the window, `active` of them still open."""
        return await _run(ctx, "alarm_summary", tools.alarm_summary, location_ids=location_ids, days=days)

    return server


def allowed_hosts() -> list[str]:
    """Host headers /mcp accepts: MCP_ALLOWED_HOSTS, else the plain names of
    ALLOWED_HOSTS - with any port (nginx passes the name only)."""
    names = settings.MCP_ALLOWED_HOSTS or [
        host for host in settings.ALLOWED_HOSTS if host and host != "*" and not host.startswith(".")
    ]
    return [variant for name in names for variant in (name, f"{name}:*")]


def build_app():
    app = build_server().streamable_http_app(
        streamable_http_path="/mcp",
        json_response=True,
        stateless_http=True,
        # No browser origins at all: agents send none.
        transport_security=TransportSecuritySettings(
            enable_dns_rebinding_protection=True, allowed_hosts=allowed_hosts(), allowed_origins=[],
        ),
    )
    return TokenAuthMiddleware(app)
