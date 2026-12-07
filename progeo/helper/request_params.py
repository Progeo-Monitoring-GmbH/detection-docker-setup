"""Reading request parameters: one line per parameter, the refusal as
RequestError (helper/basics.py) - "<name> must be an integer", 400, as the
views answered it one by one before.

`params`: request.query_params or request.data (anything with .get)."""
from datetime import datetime

from progeo.helper.basics import RequestError


def int_param(params, name, default=None, *, minimum=None, maximum=None):
    """params[name] as an int, clamped to minimum..maximum; `default` (not
    clamped) without it or when it is empty."""
    raw = params.get(name)
    if raw in (None, ""):
        return default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        raise RequestError(f"{name} must be an integer") from None
    if minimum is not None:
        value = max(minimum, value)
    if maximum is not None:
        value = min(maximum, value)
    return value


def datetime_param(params, name, default=None):
    """params[name] (ISO-8601) as a datetime; `default` without it or when it
    is empty."""
    raw = params.get(name)
    if raw in (None, ""):
        return default
    try:
        return datetime.fromisoformat(str(raw))
    except ValueError:
        raise RequestError(f"{name} must be an ISO-8601 timestamp") from None
