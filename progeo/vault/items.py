"""The credentials in a vault (docs/specs/password_manager.md, "Einträge").

An item is four opaque values of the client: its key (encrypted with the
vault key), `meta` and `secret` (encrypted with that key) and lookup tags.
Reading needs the role reader, changing editor - and in both cases the
vault's key: a pending member gets no ciphertext.

`meta` comes with the lists, `secret` only for one item at a time (GET
items/<id>/) - each of those is an audit entry: who fetched which password
when - and may be an alarm: too many of them in a short time, or the secret
of a decoy (activity.py). A change names the item's next version (the client bound the new
ciphertexts to it); another change in between is a 409, never a silent
overwrite.

For login forms the client asks with tags (POST lookup/): keyed hashes of
the page's host under each of its vaults' keys. The server matches them
without learning the host."""

from django.db import IntegrityError, transaction

from progeo.vault import activity, audit, keys, policy, protocol
from progeo.vault.common import DB, bad_request, conflict, json_object, not_found
from progeo.vault.models import VaultAudit, VaultItem, VaultItemTag, VaultMember
from progeo.vault.vaults import Role, has_key, membership, require_key, require_role

Action = VaultAudit.Action


def _time(value):
    return int(value.timestamp()) if value else None


def _json(item, secret=False):
    answer = {
        "id": str(item.pk),
        "vault_id": str(item.vault_id),
        "key_version": item.key_version,
        "wrapped_item_key": item.wrapped_item_key,
        "meta": item.meta,
        "version": item.version,
        "created_at": _time(item.created_at),
        "updated_at": _time(item.updated_at),
        "updated_by": item.updated_by_id,
    }
    if secret:
        answer["secret"] = item.secret
    return answer


def _open(request, vault_id, role, lock=False):
    """The vault for an item operation: member, role, key."""
    vault, member = membership(request.user, vault_id, lock=lock)
    require_role(member, role)
    require_key(member, vault, keys.keyset_of(request.user))
    return vault


def _item(request, item_id, role, lock=False):
    """An item of a vault the user may use - 404 for any other."""
    item = VaultItem.objects.using(DB).filter(pk=item_id).first()
    if item is None:
        raise not_found()
    vault = _open(request, item.vault_id, role, lock=lock)
    if lock:
        # Again, now that the vault's row is held: the state to change.
        item = VaultItem.objects.using(DB).select_for_update().filter(pk=item_id).first()
        if item is None:
            raise not_found()
    return vault, item


def _content(data, vault):
    """The four values of an item as sent - shapes only, the server cannot look inside."""
    if data.get("key_version") != vault.key_version:
        raise conflict("key_version_mismatch", "key_version: the vault key was rotated - fetch the vault again.",
                       key_version=vault.key_version)
    return {
        "key_version": vault.key_version,
        "wrapped_item_key": protocol.wrapped_item_key(data.get("wrapped_item_key")),
        "meta": protocol.encrypted(data.get("meta"), "meta", policy.MAX_META_BYTES),
        "secret": protocol.encrypted(data.get("secret"), "secret", policy.MAX_SECRET_BYTES),
    }, protocol.lookup_tags(data.get("lookup_tags"), policy.MAX_TAGS_PER_ITEM)


def _decoy(data) -> bool:
    """"decoy": true makes the new item a decoy - fetching its secret raises
    an alarm. No answer ever tells which items are: whoever got into a vault
    must not be able to step around them."""
    decoy = data.get("decoy", False)
    if not isinstance(decoy, bool):
        raise bad_request("invalid_format", "decoy: true or false expected.")
    return decoy


def _set_tags(item, tags):
    VaultItemTag.objects.using(DB).filter(item_id=item.pk).delete()
    VaultItemTag.objects.using(DB).bulk_create([VaultItemTag(item=item, tag=tag) for tag in tags])


def list_items(request, vault_id):
    """GET vaults/<id>/items/: every item's key and meta - no secret."""
    vault = _open(request, vault_id, Role.READER)
    items = VaultItem.objects.using(DB).filter(vault_id=vault.pk).defer("secret")
    return {"vault_id": str(vault.pk), "key_version": vault.key_version, "items": [_json(item) for item in items]}


def create(request, vault_id, data):
    """POST vaults/<id>/items/ - editor. With "decoy": true the item is a decoy."""
    try:
        with transaction.atomic(using=DB):
            vault = _open(request, vault_id, Role.EDITOR, lock=True)
            data = json_object(data)
            item_id = protocol.uuid_of(data.get("id"), "id")
            content, tags = _content(data, vault)
            decoy = _decoy(data)
            if VaultItem.objects.using(DB).filter(vault_id=vault.pk).count() >= policy.max_items_per_vault():
                raise bad_request("vault_full", "This vault holds the maximum number of items.")
            item = VaultItem.objects.using(DB).create(
                pk=item_id, vault=vault, created_by_id=request.user.pk, updated_by_id=request.user.pk,
                decoy=decoy, **content)
            _set_tags(item, tags)
            audit.record(Action.ITEM_CREATED, request, vault_id=vault.pk, item_id=item.pk)
    except IntegrityError:
        raise conflict("id_taken", "id: choose a new random id.") from None
    return _json(item, secret=True)


def read(request, item_id):
    """GET items/<id>/: the item with its secret - written to the audit log.
    An alarm (activity.secret_fetched) still answers: a refusal would tell
    the one who raised it."""
    with transaction.atomic(using=DB):
        vault, item = _item(request, item_id, Role.READER)
        audit.record(Action.ITEM_SECRET_READ, request, vault_id=vault.pk, item_id=item.pk, version=item.version)
        alarm = activity.secret_fetched(request, vault, item)
    activity.raise_alarm(request, alarm)
    return _json(item, secret=True)


def update(request, item_id, data):
    """PUT items/<id>/ - editor. `version` is the item's next version."""
    with transaction.atomic(using=DB):
        vault, item = _item(request, item_id, Role.EDITOR, lock=True)
        data = json_object(data)
        if data.get("version") != item.version + 1:
            raise conflict("version_conflict", "version: the item was changed meanwhile - fetch it again.",
                           version=item.version)
        content, tags = _content(data, vault)
        for name, value in content.items():
            setattr(item, name, value)
        item.version += 1
        item.updated_by_id = request.user.pk
        item.save(using=DB)
        _set_tags(item, tags)
        audit.record(Action.ITEM_UPDATED, request, vault_id=vault.pk, item_id=item.pk, version=item.version)
    return _json(item, secret=True)


def delete(request, item_id):
    """DELETE items/<id>/ - editor."""
    with transaction.atomic(using=DB):
        vault, item = _item(request, item_id, Role.EDITOR, lock=True)
        audit.record(Action.ITEM_DELETED, request, vault_id=vault.pk, item_id=item.pk, version=item.version)
        item.delete(using=DB)
    return {"deleted": True}


def lookup(request, data):
    """POST lookup/ {"tags": [...]}: the items of the user's vaults that carry
    one of the tags - key and meta, no secret (the client decrypts the meta,
    checks the address for real and fetches the one secret it fills in)."""
    tags = protocol.lookup_tags(json_object(data).get("tags"), policy.MAX_TAGS_PER_LOOKUP, "tags")
    if not tags:
        return {"items": []}
    keyset = keys.keyset_of(request.user)
    members = VaultMember.objects.using(DB).filter(user_id=request.user.pk).select_related("vault")
    usable = [member.vault_id for member in members if has_key(member, member.vault, keyset)]
    items = (
        VaultItem.objects.using(DB).filter(vault_id__in=usable, tags__tag__in=tags)
        .defer("secret").distinct().order_by("created_at", "id")
    )
    return {"items": [_json(item) for item in items]}
