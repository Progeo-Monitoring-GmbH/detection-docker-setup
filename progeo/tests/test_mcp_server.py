"""MCP server (progeo/mcp_server, docs/mcp.md): the signed tokens, the GET
dispatch in the token user's name (the portal's own permissions), the tools
and the HTTP endpoint end to end."""
import asyncio
import json
from datetime import UTC, datetime, timedelta

import pytest
from asgiref.sync import async_to_sync, sync_to_async
from django.db import connections
from django.db.backends.signals import connection_created

from progeo.mcp_server import server, tools
from progeo.mcp_server.dispatch import api_get, read_only_connections
from progeo.mcp_server.tokens import TokenError, authenticate, create_token, read_token
from progeo.tests import factories as f

MODULES = ("module_locations_enabled", "module_measurements_enabled", "module_notifications_enabled")
HOST = "mcp.progeo.test"


@pytest.fixture(autouse=True)
def mcp_settings(settings):
    settings.MCP_TOKEN_SECRET = "test-only-mcp-secret"
    settings.MCP_REVOKED_TOKEN_IDS = set()
    settings.MCP_TOKEN_MAX_DAYS = 90
    settings.MCP_MAX_RESULT_CHARS = 200_000
    settings.MCP_ALLOWED_HOSTS = [HOST]
    return settings


@pytest.fixture
def world():
    account = f.make_account()
    location = f.make_location(account, name=f.unique("Dachfläche Nord"), city="Musterstadt")
    other_location = f.make_location(account, name=f.unique("Tiefgarage Süd"), city="Beispielhausen")
    foreign_account = f.make_account()
    foreign_location = f.make_location(foreign_account)
    staff = f.make_user(staff=True, perms=MODULES, accounts=[account])
    customer = f.make_user(perms=MODULES, accounts=[account])
    return account, location, other_location, foreign_location, staff, customer


# -- tokens ----------------------------------------------------------------------

def test_token_round_trip(world):
    staff = world[4]
    raw, info = create_token(staff, 30, "laptop")

    user, read = authenticate(raw)

    assert raw.startswith("pgmcp_")
    assert user.pk == staff.pk
    assert read == info
    assert read.label == "laptop"


def test_token_expires(world):
    raw, _info = create_token(world[4], 30)

    with pytest.raises(TokenError, match="expired"):
        read_token(raw, now=datetime.now(UTC) + timedelta(days=31))


def test_token_of_another_secret_or_tampered_is_refused(world, mcp_settings):
    raw, _info = create_token(world[4], 30)
    tampered = raw[:-3] + ("AAA" if not raw.endswith("AAA") else "BBB")

    with pytest.raises(TokenError):
        read_token(tampered)
    mcp_settings.MCP_TOKEN_SECRET = "another-secret"
    with pytest.raises(TokenError):
        read_token(raw)


def test_revoked_token_is_refused(world, mcp_settings):
    raw, info = create_token(world[4], 30)
    mcp_settings.MCP_REVOKED_TOKEN_IDS = {info.token_id}

    with pytest.raises(TokenError, match="revoked"):
        read_token(raw)


def test_token_needs_an_active_staff_user_of_that_name(world):
    staff, customer = world[4], world[5]
    customer_token, _info = create_token(customer, 30)
    with pytest.raises(TokenError, match="not staff"):
        authenticate(customer_token)

    raw, _info = create_token(staff, 30)
    staff.username = f.unique("renamed")
    staff.save(update_fields=["username"])
    with pytest.raises(TokenError, match="not found"):
        authenticate(raw)

    raw, _info = create_token(staff, 30)
    staff.is_active = False
    staff.save(update_fields=["is_active"])
    with pytest.raises(TokenError, match="not found"):
        authenticate(raw)


@pytest.mark.parametrize("days", [0, 91])
def test_token_lifetime_is_bounded(world, days):
    with pytest.raises(ValueError, match="days"):
        create_token(world[4], days)


# -- dispatch and tools ------------------------------------------------------------

def test_api_get_applies_the_portal_permissions(world):
    _account, location, _other, foreign_location, _staff, customer = world

    assert api_get(customer, f"/v1/location/{location.pk}/").status == 200
    assert api_get(customer, f"/v1/location/{foreign_location.pk}/").status in (403, 404)


def test_list_locations_searches_and_limits(world):
    _account, location, other_location, foreign_location, staff, _customer = world

    found = tools.list_locations(staff, search="musterSTADT")
    everything = tools.list_locations(staff, limit=1)

    assert [row["id"] for row in found["locations"]] == [location.pk]
    ids = {row["id"] for row in tools.list_locations(staff, limit=500)["locations"]}
    assert {location.pk, other_location.pk} <= ids
    assert foreign_location.pk not in ids  # staff list their accounts' locations only
    assert everything["shown"] == 1
    assert everything["total"] >= 2


def test_get_location_and_failure(world):
    location, staff = world[1], world[4]

    assert tools.get_location(staff, location.pk)["name"] == location.name
    with pytest.raises(tools.ToolFailed, match="HTTP 404"):
        tools.get_location(staff, 987_654_321)


def test_active_alarms_of_one_location(world):
    _account, location, other_location, _foreign, staff, _customer = world
    f.make_alarm(f.make_device(location), triggered_ago=f.minutes(10))
    f.make_alarm(f.make_device(other_location), triggered_ago=f.minutes(5))

    alarms = tools.active_alarms(staff, location_id=location.pk)["alarms"]

    assert [alarm["location"]["id"] for alarm in alarms] == [location.pk]


def test_read_only_connections_refuse_writes():
    read_only_connections()
    try:
        connection = connections.create_connection("default")
        try:
            with connection.cursor() as cursor:
                cursor.execute("SHOW transaction_read_only")
                assert cursor.fetchone()[0] == "on"
        finally:
            connection.close()
    finally:
        connection_created.disconnect(dispatch_uid="progeo.mcp_server.read_only")


def test_result_text_is_cut(mcp_settings):
    mcp_settings.MCP_MAX_RESULT_CHARS = 50

    text = server.as_text({"rows": ["x" * 20] * 10})

    assert text.startswith('{"rows":')
    assert "[cut:" in text


# -- HTTP endpoint -------------------------------------------------------------------

@pytest.fixture
def mcp_app(monkeypatch):
    # The test's rows live in the open transaction of this thread's
    # connection: the tools run back in this thread (sync_to_async with
    # thread_sensitive under async_to_sync, see _call), not in the server's pool.
    async def in_test_thread(fn, *args, **kwargs):
        return await sync_to_async(fn, thread_sensitive=True)(*args, **kwargs)

    monkeypatch.setattr(server, "_blocking", in_test_thread)
    # A new app per request: the SDK's session manager runs one lifespan only.
    return server.build_app


def _call(build_app, payload, token=None, host=HOST):
    """One POST /mcp through a new ASGI app (with its lifespan): (status, JSON or text)."""
    app = build_app()
    headers = [(b"host", host.encode()), (b"content-type", b"application/json"),
               (b"accept", b"application/json, text/event-stream"),
               (b"mcp-protocol-version", b"2025-11-25")]
    if token:
        headers.append((b"authorization", f"Bearer {token}".encode()))
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
             "scheme": "https", "path": "/mcp", "raw_path": b"/mcp", "query_string": b"",
             "headers": headers, "client": ("127.0.0.1", 50000), "server": (host, 443)}

    async def run():
        body = [{"type": "http.request", "body": json.dumps(payload).encode(), "more_body": False}]
        done = asyncio.Event()
        sent = []

        async def receive():
            if body:
                return body.pop(0)
            await done.wait()
            return {"type": "http.disconnect"}

        async def send(message):
            sent.append(message)
            if message["type"] == "http.response.body" and not message.get("more_body"):
                done.set()

        starlette_app = app.app
        async with starlette_app.router.lifespan_context(starlette_app):
            await asyncio.wait_for(app(scope, receive, send), timeout=10)
        status = next(m["status"] for m in sent if m["type"] == "http.response.start")
        content = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
        try:
            return status, json.loads(content)
        except ValueError:
            return status, content.decode(errors="replace")

    return async_to_sync(run)()


def _rpc(method, params=None, rpc_id=1):
    return {"jsonrpc": "2.0", "id": rpc_id, "method": method, "params": params or {}}


def test_http_refuses_missing_and_customer_tokens(world, mcp_app):
    customer_token, _info = create_token(world[5], 30)

    assert _call(mcp_app, _rpc("tools/list"))[0] == 401
    assert _call(mcp_app, _rpc("tools/list"), token="pgmcp_nonsense")[0] == 401
    assert _call(mcp_app, _rpc("tools/list"), token=customer_token)[0] == 401


def test_http_lists_read_only_tools_and_calls_one(world, mcp_app):
    location, staff = world[1], world[4]
    token, _info = create_token(staff, 30)

    status, listed = _call(mcp_app, _rpc("tools/list"), token=token)
    assert status == 200, listed
    by_name = {tool["name"]: tool for tool in listed["result"]["tools"]}
    assert {"list_locations", "get_location", "location_measurements", "active_alarms"} <= set(by_name)
    assert all(tool["annotations"]["readOnlyHint"] for tool in by_name.values())

    status, called = _call(mcp_app, _rpc("tools/call", {"name": "list_locations",
                                                        "arguments": {"search": "Musterstadt"}}), token=token)
    assert status == 200, called
    result = called["result"]
    assert not result.get("isError"), result
    rows = json.loads(result["content"][0]["text"])["locations"]
    assert [row["id"] for row in rows] == [location.pk]
    assert "structuredContent" not in result  # the JSON once, as text


def test_http_reports_tool_errors(world, mcp_app):
    token, _info = create_token(world[4], 30)

    status, called = _call(mcp_app, _rpc("tools/call", {"name": "get_location",
                                                        "arguments": {"location_id": 987_654_321}}), token=token)

    assert status == 200, called
    assert called["result"]["isError"] is True
    assert "HTTP 404" in called["result"]["content"][0]["text"]


def test_http_refuses_foreign_host(world, mcp_app):
    token, _info = create_token(world[4], 30)

    status, _body = _call(mcp_app, _rpc("tools/list"), token=token, host="evil.example.net")

    assert status in (400, 403, 421)
