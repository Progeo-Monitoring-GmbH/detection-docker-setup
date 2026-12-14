"""Live news of /manusensor/ (consumer.ManuSensorConsumer, /ws/manusensor/).

Every open page joins MANUSENSOR_GROUP; the consumer passes on only what its
user may see:

- "manusensor.measurement" {project_id, sensor, status, user_id, benutzer}:
  a new site measurement (manusensor.record_measurement) - to users who may
  open the project (staff: all); the page shows a toast.
- "manusensor.module" {device_id}: a module's reservation changed hands
  (module_access.py) - every page; the one using it asks again who holds it.
  Names only the module, never who holds it.

Sent after the commit, never raising: what is stored stays stored, only the
live news is lost.
"""

from django.db import transaction

from progeo.helper.basics import elog
from progeo.werk.common import DB

MANUSENSOR_GROUP = "manusensor"
MEASUREMENT_EVENT = "manusensor.measurement"
MODULE_EVENT = "manusensor.module"


def _send_after_commit(message):
    def send():
        try:
            from asgiref.sync import async_to_sync
            from channels.layers import get_channel_layer

            layer = get_channel_layer()
            if layer is not None:
                async_to_sync(layer.group_send)(MANUSENSOR_GROUP, message)
        except Exception as exc:  # noqa: BLE001 - see the module doc
            elog(f"manusensor live news {message.get('type')} failed: {exc!r}", tag="[LIVE]")

    transaction.on_commit(send, using=DB)


def display_name(user) -> str | None:
    """The name a colleague is shown as (full name, else the login)."""
    from progeo.authentication import login_name

    if user is None or not getattr(user, "pk", None):
        return None
    return user.get_full_name().strip() or login_name(user)


def measurement_recorded(measurement):
    _send_after_commit({
        "type": MEASUREMENT_EVENT,
        "project_id": measurement.project_id,
        "sensor": measurement.sensor,
        "status": measurement.status,
        "user_id": measurement.user_id,
        "benutzer": display_name(measurement.user),
    })


def module_changed(device_id):
    _send_after_commit({"type": MODULE_EVENT, "device_id": device_id})
