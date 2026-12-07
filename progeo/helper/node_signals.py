"""A node server hands its changes to the root right away (helper/node_link.py):
saving or deleting a location, Lageplan, device or measure point, or storing a
new measurement, queues a sync run once the change is committed. Nothing
happens on any other server, on a node that is not registered, or while the
sync itself writes the root's state (node_objects.applying).

QuerySet.update() sends no signal - such a change goes with the hourly run."""

from django.conf import settings
from django.db import transaction
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver

from progeo.v1.models import (
    ProgeoDevice,
    ProgeoLageplan,
    ProgeoLocation,
    ProgeoMeasurement,
    ProgeoMeasurePoint,
)

SHARED_MODELS = (ProgeoLocation, ProgeoLageplan, ProgeoDevice, ProgeoMeasurePoint)


def _queue(using):
    if not getattr(settings, "PROGEO_CONFIG_IS_NODE_SERVER", False):
        return
    from progeo.helper import node_link
    from progeo.helper.node_objects import is_applying

    if is_applying():
        return
    transaction.on_commit(node_link.request_sync, using=using)


def _changed(sender, using, raw=False, **kwargs):
    if not raw:
        _queue(using)


for _model in SHARED_MODELS:
    post_save.connect(_changed, sender=_model, dispatch_uid=f"progeo.node_sync.save.{_model.__name__}")
    post_delete.connect(_changed, sender=_model, dispatch_uid=f"progeo.node_sync.delete.{_model.__name__}")


@receiver(post_save, sender=ProgeoMeasurement, dispatch_uid="progeo.node_sync.measurement")
def _measured(sender, created, using, raw=False, **kwargs):
    if created and not raw:
        _queue(using)
