"""The MCP tools: each one GET request to the portal API (dispatch.api_get)
in the name of the token's user, plus a little trimming so agents get short
answers. Read-only by construction - add only GET endpoints that don't write
(not /readiness/: it stores the score it computes).

Each tool is a plain function (user, **arguments) -> data, registered with
the MCP server in server.py; tests call them directly.
"""
from typing import Any

from progeo.mcp_server.dispatch import api_get


class ToolFailed(Exception):
    """The API refused or failed - the message goes to the agent."""


def _get(user, path, params=None):
    result = api_get(user, path, params)
    if not result.ok:
        data = result.data if isinstance(result.data, dict) else {}
        reason = data.get("reason") or data.get("detail")
        raise ToolFailed(f"HTTP {result.status} for {path}" + (f": {reason}" if reason else ""))
    return result.data


def _payload(data):
    """Without RequestSuccess's "success": true - a failure never gets here."""
    if isinstance(data, dict) and data.get("success") is True:
        return {key: value for key, value in data.items() if key != "success"}
    return data


def whoami(user) -> dict[str, Any]:
    """Who the agent acts as."""
    return {
        "username": user.username,
        "name": user.get_full_name() or None,
        "is_staff": user.is_staff,
        "is_superuser": user.is_superuser,
    }


LOCATION_SEARCH_FIELDS = ("name", "city", "address", "plz", "manager", "customer_project_nr")


def list_locations(user, search: str | None = None, limit: int = 50) -> dict[str, Any]:
    rows = _payload(_get(user, "/v1/location/min/")) or []
    if search:
        needle = search.strip().lower()
        rows = [
            row for row in rows
            if needle in str(row.get("project_id") or "").lower()
            or any(needle in str(row.get(field) or "").lower() for field in LOCATION_SEARCH_FIELDS)
        ]
    limit = max(1, min(limit, 500))
    return {"total": len(rows), "shown": min(len(rows), limit), "locations": rows[:limit]}


def get_location(user, location_id: int) -> Any:
    return _payload(_get(user, f"/v1/location/{int(location_id)}/"))


def get_location_by_project(user, project_id: int) -> Any:
    return _payload(_get(user, f"/v1/location/project/{int(project_id)}/"))


def location_devices(user, location_id: int) -> Any:
    return _payload(_get(user, f"/v1/location/{int(location_id)}/devices/"))


def location_measurements(user, location_id: int, device_id: int | None = None, days: int | None = None,
                          to: str | None = None, limit: int = 20) -> Any:
    params = {"device": device_id, "days": days, "to": to, "limit": max(1, min(limit, 300))}
    return _payload(_get(user, f"/v1/location/{int(location_id)}/measurements/", params))


def location_measurement_range(user, location_id: int) -> Any:
    return _payload(_get(user, f"/v1/location/{int(location_id)}/measurement-range/"))


def location_timeline(user, location_id: int, days: int = 30) -> Any:
    return _payload(_get(user, f"/v1/location/{int(location_id)}/timeline/", {"days": days}))


def active_alarms(user, location_id: int | None = None) -> Any:
    data = _payload(_get(user, "/v1/alarm/active/"))
    if location_id is not None and isinstance(data, dict):
        data = {**data, "alarms": [alarm for alarm in data.get("alarms", [])
                                   if (alarm.get("location") or {}).get("id") == int(location_id)]}
    return data


def alarm_summary(user, location_ids: list[int] | None = None, days: int | None = None) -> Any:
    params = {"ids": ",".join(str(int(pk)) for pk in location_ids) if location_ids else None, "days": days}
    return _payload(_get(user, "/v1/alarm/location_summary/", params))
