"""Node servers and what they share with their root server
(docs/specs/node_sync.md, helper/node_objects.py)."""

from django.db import models
from django.utils import timezone

from progeo.v1.models.accounts import Account
from progeo.v1.models.base import KEY_LEN


class ProgeoNode(models.Model):
    """A node server known to this root server (helper/node_root.py). Staff
    create the row with a one-time registration token; the node redeems it
    (POST /v1/node/register/) and gets its account and its own secret. Only
    the SHA-256 of token and secret are stored. Lives in "default"."""

    label = models.CharField(max_length=100, help_text="What / where the node is (staff's note)")
    # Set by the registration: the node's public id and its account.
    uid = models.CharField(max_length=32, unique=True, null=True, blank=True)
    account = models.ForeignKey(Account, on_delete=models.SET_NULL, null=True, blank=True, related_name="nodes")
    registration_hash = models.CharField(max_length=64, unique=True, null=True, blank=True)
    registration_expires_at = models.DateTimeField(null=True, blank=True)
    secret_hash = models.CharField(max_length=64, blank=True, default="")
    created = models.DateTimeField(default=timezone.now)
    registered_at = models.DateTimeField(null=True, blank=True)
    last_seen_at = models.DateTimeField(null=True, blank=True)
    # Refused from now on (registration and every sync request).
    disabled = models.BooleanField(default=False)
    # What the node said about itself when it registered (host name, version).
    info = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ["-created", "-id"]

    def __str__(self):
        state = "disabled" if self.disabled else ("registered" if self.is_registered else "pending")
        return f"🖧 {self.label} ({state})"

    @property
    def is_registered(self):
        return bool(self.uid and self.secret_hash)


class ProgeoSyncObject(models.Model):
    """A location, Lageplan, device or measure point shared between a node and
    its root server: the id both sides know it by (`uid`) and the row here.
    On the root one row per node and object, on the node `node` is empty.
    Lives in "default"; the object itself is `object_id` in the database of
    location `location_id` (ids repeat across the project databases).

    Node side only: `local_hash` / `remote_hash` are the object's state here
    and on the root when both were last brought in line - a difference to the
    current state is a change to hand over (helper/node_link.py). `meta`:
    {"file": the Lageplan file's cached hash, "detached": true - the root
    dropped the object, it is kept here but no longer synced,
    "measurement_cursor": the last measurement of a device sent to the root}."""

    class Kind(models.TextChoices):
        LOCATION = "location", "Location"
        LAGEPLAN = "lageplan", "Lageplan"
        DEVICE = "device", "Device"
        POINT = "point", "Measure point"

    node = models.ForeignKey(ProgeoNode, on_delete=models.CASCADE, null=True, blank=True, related_name="objects_shared")
    kind = models.CharField(max_length=16, choices=Kind.choices)
    # A random id - a device's is its raw_hash.
    uid = models.CharField(max_length=KEY_LEN)
    location_id = models.IntegerField(null=True, blank=True)
    object_id = models.IntegerField()
    local_hash = models.CharField(max_length=64, null=True, blank=True)
    remote_hash = models.CharField(max_length=64, null=True, blank=True)
    meta = models.JSONField(default=dict, blank=True)
    created = models.DateTimeField(default=timezone.now)
    updated = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["node", "kind", "uid"], name="progeo_syncobject_node_kind_uid"),
            # node is NULL on a node server - NULLs never collide in the constraint above.
            models.UniqueConstraint(
                fields=["kind", "uid"], condition=models.Q(node__isnull=True), name="progeo_syncobject_kind_uid_local"
            ),
        ]
        indexes = [models.Index(fields=["node", "kind", "location_id", "object_id"], name="progeo_syncobject_object")]

    def __str__(self):
        return f"🔁 {self.kind} {self.uid} -> {self.location_id}/{self.object_id}"
