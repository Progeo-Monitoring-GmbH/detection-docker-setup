"""JSON encoder of the model JSONFields that replaced the third-party
jsonfield.JSONField (raw_data, max_values, sensor_max_values, the daily report
payloads): it encodes values exactly like jsonfield's default encoder did, so
a row written after the switch looks like one written before.

Referenced by migrations (JSONField(encoder=...)) - keep the import path.
"""

import datetime
import decimal
import json
import uuid

from django.db.models.query import QuerySet
from django.utils import timezone
from django.utils.encoding import force_str
from django.utils.functional import Promise


class LegacyJSONEncoder(json.JSONEncoder):
    """jsonfield.encoder.JSONEncoder (jsonfield 3.2): date/time as ISO 8601
    (UTC as "Z"), timedelta as seconds, Decimal as float, UUID as string,
    lazy strings, querysets, bytes and numpy values."""

    def default(self, obj):  # noqa: C901 - one branch per type, as in jsonfield
        if isinstance(obj, Promise):
            return force_str(obj)
        if isinstance(obj, datetime.datetime):
            representation = obj.isoformat()
            if representation.endswith("+00:00"):
                representation = representation[:-6] + "Z"
            return representation
        if isinstance(obj, datetime.date):
            return obj.isoformat()
        if isinstance(obj, datetime.time):
            if timezone.is_aware(obj):
                raise ValueError("JSON can't represent timezone-aware times.")
            return obj.isoformat()
        if isinstance(obj, datetime.timedelta):
            return str(obj.total_seconds())
        if isinstance(obj, decimal.Decimal):
            return float(obj)
        if isinstance(obj, uuid.UUID):
            return str(obj)
        if isinstance(obj, QuerySet):
            return tuple(obj)
        if isinstance(obj, bytes):
            return obj.decode()
        if hasattr(obj, "tolist"):
            # numpy arrays and array scalars
            return obj.tolist()
        if hasattr(obj, "__getitem__"):
            cls = list if isinstance(obj, (list, tuple)) else dict
            try:
                return cls(obj)
            except Exception:  # noqa: BLE001 - falls through to the TypeError below
                pass
        elif hasattr(obj, "__iter__"):
            return tuple(obj)
        return super().default(obj)
