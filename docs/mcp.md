# MCP server for AI agents (staging)

Colleagues' agents (Claude Code and other MCP clients) read portal data over MCP:
`https://staging.api.progeo.com/mcp`. **Staging only, read-only, staff only.**

## How it works

- `progeo/mcp_server/` runs as supervisord's `mcp` program in the backend container (port 8400).
  nginx forwards `location = /mcp` there (`docker/nginx/snippets/mcp.conf`, rate limit zone `mcp`).
  Without `MCP_ENABLED` the program exits at once: on live, nothing listens, and `/mcp` gets the maintenance 503.
- Transport: Streamable HTTP, stateless, JSON answers (no SSE). SDK: `mcp` 2.x (`MCPServer`).
- Every tool is a **GET request to the portal's own API in the token user's name** (`dispatch.api_get`).
  It runs through Django's full stack: middlewares (pending access, 2FA setup, impersonation),
  DRF authentication with a JWT made for that one request, module permissions and location scoping.
  An agent sees exactly what its user sees in the portal. No tool has permission logic of its own.
- Read-only twice over: only GET requests, and every database session of the MCP process is
  `SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY` (`dispatch.read_only_connections`).
  A GET view that writes fails instead of changing data. That is why `/readiness/` is not a tool: it stores the score it computes.
- Host header check (DNS rebinding protection): `MCP_ALLOWED_HOSTS`, else the plain names of
  `DJANGO_ALLOWED_HOSTS`. Requests with an `Origin` header (browsers) are refused.
- Audit: every call is logged with the tag `[MCP]`: user, token id and label, tool, arguments, outcome, size, duration.
  The log is `/var/log/progeo/mcp.log` in the container (and in Loki).

## Tokens

The staging databases are replaced by the live dumps every night, so tokens are **not stored**.
A token is a payload signed with `MCP_TOKEN_SECRET`: token id, user id, username, label, expiry
(`progeo/mcp_server/tokens.py`). Every request still checks the user in the database: active, and staff or superuser.
A user deactivated on live loses access with the next import.

On the staging server:

```bash
docker compose exec progeo-backend python manage.py mcp_token create --user <username or e-mail> --days 30 --label laptop
docker compose exec progeo-backend python manage.py mcp_token inspect <token>
```

- At most `MCP_TOKEN_MAX_DAYS` (default 90) days.
- The token is shown once. Note its id.
- Revoke one token: add its id to `MCP_REVOKED_TOKEN_IDS` (comma-separated, `.env`), then restart `mcp`.
- Revoke all tokens: set a new `MCP_TOKEN_SECRET`, then restart `mcp`.

```bash
docker compose exec progeo-backend supervisorctl -c /run/supervisord.conf restart mcp
```

`.env` changes need a container restart first, because `django.env` is built on start.

## Connecting an agent

Claude Code:

```bash
claude mcp add --transport http progeo-staging https://staging.api.progeo.com/mcp \
  --header "Authorization: Bearer <token>"
```

Keep the token out of shared files such as a checked-in `.mcp.json`. Use `--scope user`, or an environment variable in the header.

## Tools

| Tool | API |
| --- | --- |
| `whoami` | - (the token's user) |
| `list_locations(search, limit)` | `/v1/location/min/`, filtered and cut in the tool |
| `get_location(location_id)` | `/v1/location/<id>/` |
| `get_location_by_project(project_id)` | `/v1/location/project/<nr>/` |
| `location_devices(location_id)` | `/v1/location/<id>/devices/` |
| `location_measurements(location_id, device_id, days, to, limit)` | `/v1/location/<id>/measurements/` |
| `location_measurement_range(location_id)` | `/v1/location/<id>/measurement-range/` |
| `location_timeline(location_id, days)` | `/v1/location/<id>/timeline/` |
| `active_alarms(location_id)` | `/v1/alarm/active/` |
| `alarm_summary(location_ids, days)` | `/v1/alarm/location_summary/` |

Answers are compact JSON text, cut at `MCP_MAX_RESULT_CHARS` (default 200000).

A new tool is a function in `tools.py` plus its registration in `server.build_server()`.
Use GET endpoints that don't write only. Add a test in `progeo/tests/test_mcp_server.py`.

## Settings (`.env` of the staging server)

| Setting | Default | |
| --- | --- | --- |
| `MCP_ENABLED` | `0` | `1` turns it on, together with a secret. |
| `MCP_TOKEN_SECRET` | empty | `openssl rand -hex 32`. Staging only. Never live's `SECRET_KEY`. |
| `MCP_REVOKED_TOKEN_IDS` | empty | Revoked token ids. |
| `MCP_TOKEN_MAX_DAYS` | `90` | Longest token lifetime. |
| `MCP_PORT` | `8400` | Must match `snippets/mcp.conf`. |
| `MCP_ALLOWED_HOSTS` | names of `DJANGO_ALLOWED_HOSTS` | e.g. `staging.api.progeo.com`. |
| `MCP_MAX_RESULT_CHARS` | `200000` | Longest tool answer. |

## Not yet

- **OAuth** for claude.ai / Claude Desktop connectors: the portal is already an OIDC provider
  (`progeo/oidc.py`, django-oauth-toolkit). It would need a second client, protected resource metadata
  (RFC 9728) and a token verifier for its access tokens.
- Write tools: none. If ever, then one by one, with a scope of their own.
