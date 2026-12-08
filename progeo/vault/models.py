"""The models of the password manager (docs/specs/password_manager.md) - in
"default" only (progeo/router.py).

Nothing here can be read without a key that only exists in a user's client:

- VaultKeyset: a user's keys. The public ones in the clear, the private
  ones encrypted with a key derived from the master password in the client
  (Argon2id). The server keeps a salted hash of a second derived key to
  check an unlock - never the password, never a key that decrypts.
- VaultSession: an unlocked vault - the hash of the token a client got for
  the right master password. Short-lived (policy.py).
- VaultDevice: a browser that unlocked a user's vault before - an unlock
  from any other is mailed to the user (activity.py).
- Vault: a personal vault (one per user) or a shared one. Its name is
  encrypted with the vault key.
- VaultMember: who may use a vault, in which role, and the vault key sealed
  to that user's public key with the signature of who granted it. Without a
  sealed key the membership is pending.
- VaultItem: one credential. `meta` (name, user name, addresses) and
  `secret` (password, notes, TOTP seed) are encrypted with the item's own
  key, which is encrypted with the vault key. VaultItemTag: keyed hashes of
  its hosts, to find it for a login form without telling the server the host.
- VaultAudit: who did what - append-only, every entry chained to the one
  before (audit.py). Never a value.
"""

import uuid

from django.contrib.auth.models import User
from django.db import models
from django.db.models import Q


class VaultKeyset(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE, related_name="vault_keyset")
    # How the client derives the master key (protocol.kdf) - handed back to the user's clients.
    kdf = models.CharField(max_length=16)
    kdf_memory_kib = models.PositiveIntegerField()
    kdf_iterations = models.PositiveIntegerField()
    kdf_parallelism = models.PositiveIntegerField()
    kdf_salt = models.CharField(max_length=128)
    # SHA-256(auth_salt + the client's auth key), hex (keys.py) - not the password.
    auth_salt = models.CharField(max_length=64)
    auth_verifier = models.CharField(max_length=64)
    # Public keys: HPKE suite + encryption key, Ed25519 signing key, and the
    # signing key's signature over the encryption key.
    suite = models.CharField(max_length=64)
    enc_public_key = models.TextField()
    sig_public_key = models.CharField(max_length=64)
    key_signature = models.CharField(max_length=128)
    # protocol.fingerprint of the three above.
    fingerprint = models.CharField(max_length=64, db_index=True)
    # Both private keys, encrypted in the client (AES-256-GCM, key from the master password).
    protected_private_keys = models.TextField()
    # Wrong master passwords since the last right one, and until when the
    # keyset is locked (seconds since the epoch, common.now).
    failed_unlocks = models.PositiveIntegerField(default=0)
    last_failed_at = models.BigIntegerField(default=0)
    locked_until = models.BigIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    password_changed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "keyset"

    def __str__(self):
        return f"keys of user {self.user_id} ({self.fingerprint[:16]})"


class VaultDevice(models.Model):
    """A browser - the portal in it, or the extension - that unlocked a
    user's vault with the right master password (activity.py)."""

    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="vault_devices")
    # SHA-256 of the random id the client keeps, hex - the id itself is only ever in the client.
    device_hash = models.CharField(max_length=64)
    # "portal" or "extension" (activity.CLIENTS).
    client = models.CharField(max_length=16, blank=True, default="")
    user_agent = models.CharField(max_length=255, blank=True, default="")
    # Seconds since the epoch (common.now).
    first_seen_at = models.BigIntegerField()
    last_seen_at = models.BigIntegerField()
    first_ip = models.CharField(max_length=64, blank=True, default="")
    last_ip = models.CharField(max_length=64, blank=True, default="")

    class Meta:
        verbose_name = "known device"
        constraints = [
            models.UniqueConstraint(fields=["user", "device_hash"], name="vault_device_unique"),
        ]

    def __str__(self):
        return f"device {self.device_hash[:16]} of user {self.user_id}"


class VaultSession(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="vault_sessions")
    # The browser it was unlocked in - null: the client named none.
    device = models.ForeignKey(VaultDevice, on_delete=models.SET_NULL, null=True, blank=True, related_name="sessions")
    # SHA-256 of the token, hex - the token itself is only ever in the client.
    token_hash = models.CharField(max_length=64, unique=True)
    # Seconds since the epoch (common.now).
    created_at = models.BigIntegerField()
    last_used_at = models.BigIntegerField()
    expires_at = models.BigIntegerField()
    ip = models.CharField(max_length=64, blank=True, default="")
    user_agent = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        verbose_name = "unlocked session"

    def __str__(self):
        return f"session of user {self.user_id}"


class Vault(models.Model):
    class Kind(models.TextChoices):
        PERSONAL = "personal", "personal"
        SHARED = "shared", "shared"

    # Chosen by the client: the ciphertexts are bound to it (protocol.aad).
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    kind = models.CharField(max_length=16, choices=Kind.choices)
    # A personal vault's user (null for a shared one).
    owner = models.ForeignKey(User, on_delete=models.CASCADE, null=True, blank=True, related_name="+")
    # Encrypted with the vault key.
    name = models.TextField()
    # The version of the vault key - raised by a rotation (vaults.rotate).
    key_version = models.PositiveIntegerField(default=1)
    # Someone who held the key left: rotate it (and change the passwords).
    rotation_required = models.BooleanField(default=False)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner"], condition=Q(kind="personal"), name="vault_one_personal_per_user"),
            models.CheckConstraint(
                condition=Q(kind="personal", owner__isnull=False) | Q(kind="shared", owner__isnull=True),
                name="vault_owner_matches_kind",
            ),
        ]

    def __str__(self):
        return f"{self.kind} vault {self.pk}"


class VaultMember(models.Model):
    class Role(models.IntegerChoices):
        """The levels of access to a vault - each includes the ones below."""

        READER = 10, "reader"      # read and use the items
        EDITOR = 20, "editor"      # ... create, change and delete items
        MANAGER = 30, "manager"    # ... members, their roles, the vault itself

    vault = models.ForeignKey(Vault, on_delete=models.CASCADE, related_name="members")
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="vault_memberships")
    role = models.PositiveSmallIntegerField(choices=Role.choices)
    # The vault key sealed to the user's encryption key (HPKE) - "" while the
    # membership is pending: granted, but no client of a manager has sealed
    # the key yet (or the user's keys are new).
    wrapped_key = models.TextField(blank=True, default="")
    # What the key was sealed for: the vault's key version and the user's keys.
    key_version = models.PositiveIntegerField(default=0)
    key_fingerprint = models.CharField(max_length=64, blank=True, default="")
    # Who sealed it, with which keys, and the signature over the grant
    # (protocol.grant_message) - the member's client verifies it.
    granted_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    granted_by_fingerprint = models.CharField(max_length=64, blank=True, default="")
    grant_signature = models.CharField(max_length=128, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "member"
        constraints = [
            models.UniqueConstraint(fields=["vault", "user"], name="vault_member_unique"),
        ]

    def __str__(self):
        return f"user {self.user_id} in {self.vault_id} ({self.get_role_display()})"


class VaultItem(models.Model):
    # Chosen by the client, like the vault's.
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    vault = models.ForeignKey(Vault, on_delete=models.CASCADE, related_name="items")
    # The item's key, encrypted with the vault key of this version.
    key_version = models.PositiveIntegerField()
    wrapped_item_key = models.TextField()
    # Encrypted with the item's key. `meta` is listed, `secret` only handed
    # out one item at a time - and every time written to the audit log.
    meta = models.TextField()
    secret = models.TextField()
    # Counts the changes: the ciphertexts are bound to it, a change names the next one.
    version = models.PositiveIntegerField(default=1)
    # A decoy: nobody has a reason to fetch its secret - whoever does raises
    # an alarm (activity.py). Set when the item is made, told to no client.
    decoy = models.BooleanField(default=False)
    created_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    updated_by = models.ForeignKey(User, on_delete=models.SET_NULL, null=True, blank=True, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "item"
        ordering = ("created_at", "id")

    def __str__(self):
        return f"item {self.pk}"


class VaultItemTag(models.Model):
    """HMAC of one host of an item under a key derived from the vault key."""

    item = models.ForeignKey(VaultItem, on_delete=models.CASCADE, related_name="tags")
    tag = models.CharField(max_length=43, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["item", "tag"], name="vault_item_tag_unique"),
        ]

    def __str__(self):
        return f"tag of {self.item_id}"


class AppendOnly(Exception):
    """The audit log is only ever appended to."""


class _AuditQuerySet(models.QuerySet):
    def update(self, **kwargs):
        raise AppendOnly("the audit log cannot be changed")

    def delete(self):
        raise AppendOnly("the audit log cannot be deleted")


class VaultAudit(models.Model):
    class Action(models.TextChoices):
        KEYS_ENROLLED = "keys_enrolled", "keys created"
        KEYS_RESET = "keys_reset", "keys reset"
        PASSWORD_CHANGED = "password_changed", "master password changed"
        UNLOCKED = "unlocked", "vault unlocked"
        UNLOCK_FAILED = "unlock_failed", "wrong master password"
        UNLOCK_LOCKED = "unlock_locked", "locked after wrong master passwords"
        LOCKED = "locked", "vault locked"
        SESSIONS_REVOKED = "sessions_revoked", "sessions revoked"
        VAULT_CREATED = "vault_created", "vault created"
        VAULT_RENAMED = "vault_renamed", "vault renamed"
        VAULT_DELETED = "vault_deleted", "vault deleted"
        VAULT_LOST = "vault_lost", "vault lost (no one holds its key)"
        VAULT_ROTATED = "vault_rotated", "vault key rotated"
        MEMBER_ADDED = "member_added", "member added"
        MEMBER_KEY_GRANTED = "member_key_granted", "vault key handed to member"
        MEMBER_ROLE_CHANGED = "member_role_changed", "role changed"
        MEMBER_REMOVED = "member_removed", "member removed"
        ITEM_CREATED = "item_created", "item created"
        ITEM_UPDATED = "item_updated", "item changed"
        ITEM_DELETED = "item_deleted", "item deleted"
        ITEM_SECRET_READ = "item_secret_read", "secret fetched"
        ALERT_BULK_READ = "alert_bulk_read", "alarm: many secrets fetched"
        ALERT_DECOY_READ = "alert_decoy_read", "alarm: secret of a decoy fetched"
        DENIED = "denied", "refused"

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    # Not foreign keys: an entry outlives the user, the vault and the item,
    # and nothing may ever update it (the table refuses UPDATE and DELETE).
    user_id = models.IntegerField(null=True, blank=True, db_index=True)
    username = models.CharField(max_length=150, blank=True, default="")
    action = models.CharField(max_length=32, choices=Action.choices, db_index=True)
    vault_id = models.UUIDField(null=True, blank=True, db_index=True)
    item_id = models.UUIDField(null=True, blank=True)
    target_user_id = models.IntegerField(null=True, blank=True)
    # Roles, versions, counts - never a value.
    detail = models.JSONField(default=dict, blank=True)
    ip = models.CharField(max_length=64, blank=True, default="")
    # The chain (audit.py): seconds since the epoch as hashed, which key
    # made the hash, the hash of the entry before and this entry's.
    ts = models.BigIntegerField()
    key_id = models.CharField(max_length=16)
    prev_hash = models.CharField(max_length=64)
    entry_hash = models.CharField(max_length=64, unique=True)

    objects = _AuditQuerySet.as_manager()

    class Meta:
        verbose_name = "audit entry"
        verbose_name_plural = "audit entries"
        ordering = ("id",)

    def __str__(self):
        return f"#{self.pk} {self.action} by {self.username or self.user_id}"

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise AppendOnly("the audit log cannot be changed")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise AppendOnly("the audit log cannot be deleted")
