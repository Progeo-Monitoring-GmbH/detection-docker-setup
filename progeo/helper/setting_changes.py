"""The history of the settings the measurements are shown against
(ProgeoSettingChange): the location's alarm_threshold and a device's
pull_resistance. A change shifts the plots from then on (the Zeitreihe reads
values as a multiple of the threshold, the pull resistance scales the
readings), so the Zeitreihe and the Analyse page's lowest plot draw a
vertical line at every change.

Recorded by save signals, whoever saves - the Einstellungen tab, the device
config, the admin, threshold_fine_tune, a node server's sync: pre_save
reads the stored value, post_save records the change once the save went
through (after the transaction's commit). Not seen: QuerySet.update() and
raw SQL (the project database mirrors, project_db_move) - nothing in the
app changes either setting that way. A new row is no change.

The row goes to the location's project database (location_db) - for a
location saved in "default" while PROJECT_DB_SPLIT is on that is its
project's, otherwise the database it was saved in; a device's change goes
to the device's database."""

from django.db import DEFAULT_DB_ALIAS, transaction
from django.db.models.signals import post_save, pre_save
from django.utils import timezone

from progeo.helper.basics import elog
from progeo.v1.models import ProgeoDevice, ProgeoLocation, ProgeoSettingChange

# The tracked field of each model.
TRACKED = {
    ProgeoLocation: ProgeoSettingChange.Field.ALARM_THRESHOLD,
    ProgeoDevice: ProgeoSettingChange.Field.PULL_RESISTANCE,
}

# At most this many changes per location go to the frontend (newest).
MAX_CHANGES = 500

_PENDING = "_setting_change_before"


def _number(value):
    return None if value is None else float(value)


def _remember_before(sender, instance, raw=False, using=None, update_fields=None, **kwargs):
    """pre_save: the stored value of the tracked field, on the instance until post_save."""
    instance.__dict__.pop(_PENDING, None)
    field = TRACKED[sender]
    if raw or instance.pk is None or instance._state.adding:
        return
    if update_fields is not None and field not in update_fields:
        return
    stored = list(sender.objects.using(using).filter(pk=instance.pk).values_list(field, flat=True)[:1])
    if stored:
        instance.__dict__[_PENDING] = stored[0]


def _target_db(sender, instance, using):
    if sender is ProgeoLocation and using == DEFAULT_DB_ALIAS:
        from progeo.helper.project_dbs import location_db

        return location_db(instance, instance.account)
    return using


def _record_change(sender, instance, created=False, raw=False, using=None, **kwargs):
    """post_save: a changed value is recorded once the save is committed."""
    if _PENDING not in instance.__dict__:
        return
    before = instance.__dict__.pop(_PENDING)
    field = TRACKED[sender]
    after = getattr(instance, field)
    if created or raw or _number(before) == _number(after):
        return
    location_id = instance.pk if sender is ProgeoLocation else instance.location_id
    if location_id is None:
        return  # A device without a location is shown nowhere.
    from progeo.helper.readiness_qa import request_user

    user = request_user()
    change = ProgeoSettingChange(
        location_id=location_id,
        device_id=instance.pk if sender is ProgeoDevice else None,
        field=field,
        old_value=_number(before),
        new_value=_number(after),
        changed_at=timezone.now(),
        changed_by_id=user.pk if user is not None else None,
    )
    target = _target_db(sender, instance, using)

    def store():
        # Never fails the save itself: the history is an aid for the plots. The
        # savepoint keeps a failed insert from breaking an outer transaction.
        try:
            with transaction.atomic(using=target):
                change.save(using=target)
        except Exception as exc:  # noqa: BLE001
            elog(f"[setting_changes] {field} of location {location_id} not recorded in {target}: {exc}")

    transaction.on_commit(store, using=using)


for _model in TRACKED:
    pre_save.connect(_remember_before, sender=_model, dispatch_uid=f"progeo.setting_changes.before.{_model.__name__}")
    post_save.connect(_record_change, sender=_model, dispatch_uid=f"progeo.setting_changes.after.{_model.__name__}")


def changes_of(location, db, device_ids=None):
    """The location's setting changes in `db`, oldest first (the newest
    MAX_CHANGES) - as the frontend draws them: {"id", "field", "ts" (epoch
    seconds), "old_value", "new_value", "device_id", "device_name"}.
    `device_ids`: only the pull_resistance changes of those devices (the
    threshold's always)."""
    rows = ProgeoSettingChange.objects.using(db).filter(location_id=location.pk)
    rows = list(rows.order_by("-changed_at", "-id")[:MAX_CHANGES])
    rows.reverse()
    if device_ids is not None:
        wanted = set(device_ids)
        rows = [row for row in rows if row.device_id is None or row.device_id in wanted]
    ids = {row.device_id for row in rows if row.device_id is not None}
    names = {
        device.pk: device.display_name
        for device in ProgeoDevice.objects.using(db).filter(pk__in=ids).only("pk", "mac", "hardware", "raw_hash")
    } if ids else {}
    return [
        {
            "id": row.pk,
            "field": row.field,
            "ts": row.changed_at.timestamp(),
            "old_value": row.old_value,
            "new_value": row.new_value,
            "device_id": row.device_id,
            "device_name": names.get(row.device_id) if row.device_id is not None else None,
        }
        for row in rows
    ]
