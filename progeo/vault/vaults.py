"""Vaults and who may use them (docs/specs/password_manager.md, "Tresore und
Freigaben").

Access has two halves, and a member needs both:
- the role, kept and enforced here: reader < editor < manager;
- the vault key, sealed to the member's public key by a client that holds
  it. The server cannot make one. A membership without it is pending.

Who hands a key over signs the grant (protocol.grant_message); the server
verifies the signature before it stores the key, the member's client again
before it trusts it. Taking a member's access away is the server's part
only: the member may have kept the key - the vault is marked for a rotation
(rotate), and the passwords in it should be changed.

A vault's administrator (module_vault_admin) sees who is a member of what
and can take access away, never give it: no key, no content."""

from django.contrib.auth.models import Permission, User
from django.db import IntegrityError, transaction
from django.db.models import Count, F, Q

from progeo.decorator import holds_permission
from progeo.vault import audit, keys, policy, protocol
from progeo.vault.common import ADMIN, DB, SHARE, USE, bad_request, conflict, forbidden, json_object, not_found
from progeo.vault.models import Vault, VaultAudit, VaultItem, VaultItemTag, VaultKeyset, VaultMember

Role = VaultMember.Role
Action = VaultAudit.Action
ROLES = {role.label: role for role in Role}

#: A membership without the key (pending).
NO_KEY = {"wrapped_key": "", "key_version": 0, "key_fingerprint": "", "granted_by_id": None,
          "granted_by_fingerprint": "", "grant_signature": ""}


# ---------------------------------------------------------------------------- who holds what

def keyholders(vault):
    """The members whose sealed key is the vault's current one, made for the
    keys they have now."""
    return (
        VaultMember.objects.using(DB)
        .filter(vault_id=vault.pk, key_version=vault.key_version)
        .exclude(wrapped_key="")
        .filter(key_fingerprint=F("user__vault_keyset__fingerprint"))
    )


def has_key(member, vault, keyset) -> bool:
    return bool(member.wrapped_key) and keyset is not None and member.key_version == vault.key_version \
        and member.key_fingerprint == keyset.fingerprint


def membership(user, vault_id, lock=False):
    """(vault, member) of a vault the user is a member of - 404 otherwise,
    whether the vault exists or not. `lock`: the vault's row, for a change."""
    vaults = Vault.objects.using(DB)
    if lock:
        vaults = vaults.select_for_update()
    vault = vaults.filter(pk=vault_id).first()
    member = VaultMember.objects.using(DB).filter(vault_id=vault_id, user_id=user.pk).first() if vault else None
    if member is None:
        raise not_found()
    return vault, member


def require_role(member, role):
    if member.role < role:
        raise forbidden("role_required", f"This needs the role '{role.label}' in the vault.", required=role.label)


def require_key(member, vault, keyset):
    if not has_key(member, vault, keyset):
        raise forbidden("membership_pending", "The vault key has not been handed to you yet.")


def eligible(user) -> bool:
    """May be a member at all: an active user with the module's permission."""
    return holds_permission(user, USE)


def _user_id(value):
    """A user id as JSON sends it - a number, nothing that merely counts as one."""
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _role(value):
    role = ROLES.get(value) if isinstance(value, str) else None
    if role is None:
        raise bad_request("invalid_format", f"role: one of {', '.join(ROLES)} expected.")
    return role


def _grant(vault_id, key_version, granter_keyset, recipient_keyset, data) -> dict:
    """The fields of a membership that holds the key - after checking that the
    sealed key has the shape of the recipient's suite and that the granter
    signed exactly this grant."""
    stated = data.get("recipient_fingerprint")
    if stated is not None and stated != recipient_keyset.fingerprint:
        raise conflict("recipient_keys_changed", "The recipient's keys changed - fetch them again.")
    wrapped = protocol.sealed_key(data.get("wrapped_key"), "wrapped_key", recipient_keyset.suite)
    signature = protocol.signature(data.get("grant_signature"), "grant_signature")
    message = protocol.grant_message(vault_id, key_version, granter_keyset.user_id, recipient_keyset.user_id,
                                     recipient_keyset.fingerprint, wrapped)
    if not protocol.verify_signature(granter_keyset.sig_public_key, message, signature):
        raise bad_request("invalid_signature", "grant_signature: does not verify for this vault, key and recipient.")
    return {"wrapped_key": wrapped, "key_version": key_version, "key_fingerprint": recipient_keyset.fingerprint,
            "granted_by_id": granter_keyset.user_id, "granted_by_fingerprint": granter_keyset.fingerprint,
            "grant_signature": signature}


def _keysets(user_ids) -> dict:
    return {keyset.user_id: keyset for keyset in VaultKeyset.objects.using(DB).filter(user_id__in=set(user_ids))}


# ---------------------------------------------------------------------------- answers

def _member_json(member, vault, keysets, users):
    keyset = keysets.get(member.user_id)
    user = users.get(member.user_id)
    return {
        "user_id": member.user_id,
        "username": getattr(user, "username", ""),
        "name": user.get_full_name() if user else "",
        "active": bool(user and user.is_active),
        "role": Role(member.role).label,
        "has_key": has_key(member, vault, keyset),
        "enrolled": keyset is not None,
        # To seal the key for a pending member - and to check the fingerprint with them.
        "keys": keys.public_keys(keyset) if keyset else None,
    }


def _vault_json(vault, member, keysets, counts=None):
    held = has_key(member, vault, keysets.get(member.user_id))
    granter = keysets.get(member.granted_by_id) if held else None
    answer = {
        "id": str(vault.pk),
        "kind": vault.kind,
        "name": vault.name,
        "key_version": vault.key_version,
        "rotation_required": vault.rotation_required,
        "role": Role(member.role).label,
        "has_key": held,
        "key": {
            "wrapped_key": member.wrapped_key,
            "key_version": member.key_version,
            "grant_signature": member.grant_signature,
            "granted_by": {
                "user_id": member.granted_by_id,
                "fingerprint": member.granted_by_fingerprint,
                # The granter's public keys, to verify the signature (and to
                # compare with the fingerprint the client trusts). None: the
                # granter's keys are not the ones that signed any more - the
                # grant cannot be verified, ask for a new one.
                "keys": keys.public_keys(granter)
                if granter is not None and granter.fingerprint == member.granted_by_fingerprint else None,
            },
        } if held else None,
    }
    if counts is not None:
        answer.update(counts)
    return answer


# ---------------------------------------------------------------------------- vaults

def list_vaults(request):
    """GET vaults/: the user's vaults, each with the user's sealed key."""
    members = list(
        VaultMember.objects.using(DB).filter(user_id=request.user.pk).select_related("vault")
        .order_by("vault__kind", "vault__created_at")
    )
    vault_ids = [member.vault_id for member in members]
    keysets = _keysets([request.user.pk, *(member.granted_by_id for member in members if member.granted_by_id)])
    counted = {
        row["pk"]: row for row in
        Vault.objects.using(DB).filter(pk__in=vault_ids)
        .annotate(member_count=Count("members", distinct=True), item_count=Count("items", distinct=True))
        .values("pk", "member_count", "item_count")
    }
    return {"vaults": [
        _vault_json(member.vault, member, keysets, {
            "members": counted[member.vault_id]["member_count"], "items": counted[member.vault_id]["item_count"]})
        for member in members
    ]}


def create(request, keyset, data, kind):
    """A new vault with the creating user as its manager, holding the key
    the client made and sealed to itself."""
    data = json_object(data)
    vault_id = protocol.uuid_of(data.get("id"), "id")
    name = protocol.encrypted(data.get("name"), "name", policy.MAX_NAME_BYTES)
    grant = _grant(vault_id, 1, keyset, keyset, data)
    user = request.user
    try:
        with transaction.atomic(using=DB):
            vault = Vault.objects.using(DB).create(
                pk=vault_id, kind=kind, owner_id=user.pk if kind == Vault.Kind.PERSONAL else None,
                name=name, created_by_id=user.pk,
            )
            member = VaultMember.objects.using(DB).create(vault=vault, user_id=user.pk, role=Role.MANAGER, **grant)
            audit.record(Action.VAULT_CREATED, request, vault_id=vault.pk, kind=str(kind))
    except IntegrityError:
        raise conflict("id_taken", "id: choose a new random id.") from None
    return _vault_json(vault, member, {user.pk: keyset})


def create_shared(request, data):
    """POST vaults/ - needs module_vault_share."""
    if not holds_permission(request.user, SHARE):
        raise forbidden("permission_required", "Missing required permissions", missing_permissions=[SHARE])
    return create(request, keys.keyset_of(request.user), data, Vault.Kind.SHARED)


def detail(request, vault_id):
    """GET vaults/<id>/: the vault and its members - every member sees who
    else has access."""
    vault, member = membership(request.user, vault_id)
    members = list(VaultMember.objects.using(DB).filter(vault_id=vault.pk).order_by("-role", "created_at"))
    keysets = _keysets([*(row.user_id for row in members), *(row.granted_by_id for row in members if row.granted_by_id)])
    users = {user.pk: user for user in User.objects.using(DB).filter(pk__in=[row.user_id for row in members])}
    answer = _vault_json(vault, member, keysets, {"members": len(members), "items": vault.items.count()})
    answer["member_list"] = [_member_json(row, vault, keysets, users) for row in members]
    return answer


def rename(request, vault_id, data):
    """PATCH vaults/<id>/ {"name"} - manager."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        require_role(member, Role.MANAGER)
        require_key(member, vault, keys.keyset_of(request.user))
        vault.name = protocol.encrypted(json_object(data).get("name"), "name", policy.MAX_NAME_BYTES)
        vault.save(using=DB, update_fields=["name", "updated_at"])
        audit.record(Action.VAULT_RENAMED, request, vault_id=vault.pk)
    return {"id": str(vault.pk), "name": vault.name}


def delete(request, vault_id):
    """DELETE vaults/<id>/ - manager; the personal vault goes only with the keys (keys.reset)."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        require_role(member, Role.MANAGER)
        if vault.kind == Vault.Kind.PERSONAL:
            raise bad_request("personal_vault", "The personal vault cannot be deleted.")
        audit.record(Action.VAULT_DELETED, request, vault_id=vault.pk, items=vault.items.count(),
                     members=vault.members.count())
        vault.delete(using=DB)
    return {"deleted": True}


# ---------------------------------------------------------------------------- members

def _managers(vault):
    return VaultMember.objects.using(DB).filter(vault_id=vault.pk, role=Role.MANAGER)


def add_member(request, vault_id, data):
    """POST vaults/<id>/members/ {"user_id", "role", "wrapped_key"?,
    "grant_signature"?} - manager. With a sealed key the member has access
    at once; without, the membership waits for one (the user has no keys yet)."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        require_role(member, Role.MANAGER)
        if vault.kind == Vault.Kind.PERSONAL:
            raise bad_request("personal_vault", "A personal vault cannot be shared.")
        data = json_object(data)
        role = _role(data.get("role"))
        target = User.objects.using(DB).filter(pk=_user_id(data.get("user_id"))).first()
        if target is None or not eligible(target):
            raise bad_request("user_not_eligible", "user_id: not a user who may use the password manager.")
        if VaultMember.objects.using(DB).filter(vault_id=vault.pk, user_id=target.pk).exists():
            raise conflict("already_member", "This user is a member already.")
        grant = dict(NO_KEY)
        if data.get("wrapped_key") is not None:
            grant = _key_for(request, vault, member, target, data)
        row = VaultMember.objects.using(DB).create(vault=vault, user_id=target.pk, role=role, **grant)
        audit.record(Action.MEMBER_ADDED, request, vault_id=vault.pk, target_user_id=target.pk, role=role.label,
                     with_key=bool(row.wrapped_key))
    return _member_json(row, vault, _keysets([target.pk]), {target.pk: target})


def _key_for(request, vault, member, target, data):
    """A grant of the vault's current key from the requesting member to `target`."""
    granter_keyset = keys.keyset_of(request.user)
    require_key(member, vault, granter_keyset)
    target_keyset = keys.keyset_of(target)
    if target_keyset is None:
        raise conflict("recipient_not_enrolled", "This user has no keys yet - add them without a key.")
    return _grant(vault.pk, vault.key_version, granter_keyset, target_keyset, data)


def update_member(request, vault_id, user_id, data):
    """PATCH vaults/<id>/members/<user>/ - manager: {"role"} changes the role,
    {"wrapped_key", "grant_signature"} hands the key to a pending member."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        require_role(member, Role.MANAGER)
        data = json_object(data)
        role = _role(data["role"]) if "role" in data else None
        if role is None and data.get("wrapped_key") is None:
            raise bad_request("invalid_format", "role or wrapped_key expected.")
        row = VaultMember.objects.using(DB).filter(vault_id=vault.pk, user_id=user_id).select_related("user").first()
        if row is None:
            raise not_found()
        if role is not None and role != row.role:
            _set_role(request, vault, row, role)
        if data.get("wrapped_key") is not None:
            if not eligible(row.user):
                raise bad_request("user_not_eligible", "This user may not use the password manager.")
            for name, value in _key_for(request, vault, member, row.user, data).items():
                setattr(row, name, value)
            row.save(using=DB)
            audit.record(Action.MEMBER_KEY_GRANTED, request, vault_id=vault.pk, target_user_id=row.user_id,
                         key_version=vault.key_version)
    return _member_json(row, vault, _keysets([row.user_id]), {row.user_id: row.user})


def _set_role(request, vault, row, role):
    if vault.kind == Vault.Kind.PERSONAL:
        raise bad_request("personal_vault", "A personal vault has one member.")
    if row.role == Role.MANAGER and not _managers(vault).exclude(pk=row.pk).exists():
        raise conflict("last_manager", "A vault needs a manager - make someone else one first.")
    before = Role(row.role).label
    row.role = role
    row.save(using=DB, update_fields=["role", "updated_at"])
    audit.record(Action.MEMBER_ROLE_CHANGED, request, vault_id=vault.pk, target_user_id=row.user_id,
                 role=role.label, before=before)


def _remove(request, vault, row, by_admin=False):
    if vault.kind == Vault.Kind.PERSONAL:
        raise bad_request("personal_vault", "A personal vault has one member.")
    if row.role == Role.MANAGER and not _managers(vault).exclude(pk=row.pk).exists():
        raise conflict("last_manager", "A vault needs a manager - make someone else one first, or delete the vault.")
    held = bool(row.wrapped_key)
    row.delete(using=DB)
    if held and not vault.rotation_required:
        # They may have kept the key: rotate it, change the passwords.
        vault.rotation_required = True
        vault.save(using=DB, update_fields=["rotation_required", "updated_at"])
    audit.record(Action.MEMBER_REMOVED, request, vault_id=vault.pk, target_user_id=row.user_id, held_key=held,
                 by_admin=by_admin)
    return {"removed": True, "rotation_required": vault.rotation_required}


def remove_member(request, vault_id, user_id):
    """DELETE vaults/<id>/members/<user>/ - a manager removes anyone, every
    member themselves."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        if int(user_id) != request.user.pk:
            require_role(member, Role.MANAGER)
        row = VaultMember.objects.using(DB).filter(vault_id=vault.pk, user_id=user_id).first()
        if row is None:
            raise not_found()
        return _remove(request, vault, row)


# ---------------------------------------------------------------------------- rotation

def rotate(request, vault_id, data):
    """POST vaults/<id>/rotate/ - manager: a new vault key, all at once or
    not at all. The client sends the next key version, the name and every
    item's key encrypted with the new key, the lookup tags made with it, and
    the new key sealed and signed for every member who keeps access. A
    member left out becomes pending; an item left out, changed meanwhile or
    unknown refuses the whole rotation."""
    with transaction.atomic(using=DB):
        vault, member = membership(request.user, vault_id, lock=True)
        require_role(member, Role.MANAGER)
        granter_keyset = keys.keyset_of(request.user)
        require_key(member, vault, granter_keyset)
        data = json_object(data)
        name = protocol.encrypted(data.get("name"), "name", policy.MAX_NAME_BYTES)
        new_members, new_items = data.get("members"), data.get("items")
        if not isinstance(new_members, list) or not isinstance(new_items, list) \
                or not all(isinstance(entry, dict) for entry in (*new_members, *new_items)):
            raise bad_request("invalid_format", "members and items: lists of objects expected.")
        version = vault.key_version + 1
        if data.get("key_version") != version:
            raise conflict("key_version_mismatch", "key_version: the next version of the vault key expected.",
                           key_version=vault.key_version)

        rows = {row.user_id: row for row in
                VaultMember.objects.using(DB).filter(vault_id=vault.pk).select_related("user")}
        keysets = _keysets(rows)
        granted = {}
        for entry in new_members:
            user_id = _user_id(entry.get("user_id"))
            row, keyset = rows.get(user_id), keysets.get(user_id)
            if row is None or keyset is None or user_id in granted or not eligible(row.user):
                raise bad_request("invalid_members", "members: each an enrolled member of the vault, once.")
            granted[user_id] = _grant(vault.pk, version, granter_keyset, keyset, entry)
        if request.user.pk not in granted:
            raise bad_request("invalid_members", "members: the new key for yourself is missing.")

        items = {str(item.pk): item for item in VaultItem.objects.using(DB).filter(vault_id=vault.pk)}
        seen = set()
        tags = []
        for entry in new_items:
            item = items.get(entry.get("id")) if isinstance(entry.get("id"), str) else None
            if item is None or str(item.pk) in seen or entry.get("version") != item.version:
                raise conflict("items_changed", "items: not the vault's current items - fetch them again.")
            seen.add(str(item.pk))
            item.wrapped_item_key = protocol.wrapped_item_key(entry.get("wrapped_item_key"))
            item.key_version = version
            tags += [VaultItemTag(item=item, tag=tag) for tag in
                     protocol.lookup_tags(entry.get("lookup_tags"), policy.MAX_TAGS_PER_ITEM)]
        if len(seen) != len(items):
            raise conflict("items_changed", "items: not the vault's current items - fetch them again.")

        VaultItem.objects.using(DB).bulk_update(items.values(), ["wrapped_item_key", "key_version"], batch_size=500)
        VaultItemTag.objects.using(DB).filter(item__vault_id=vault.pk).delete()
        VaultItemTag.objects.using(DB).bulk_create(tags, batch_size=1000)
        for row in rows.values():
            for field, value in granted.get(row.user_id, NO_KEY).items():
                setattr(row, field, value)
            row.save(using=DB)
        vault.key_version = version
        vault.name = name
        vault.rotation_required = False
        vault.save(using=DB, update_fields=["key_version", "name", "rotation_required", "updated_at"])
        audit.record(Action.VAULT_ROTATED, request, vault_id=vault.pk, key_version=version, items=len(items),
                     members=len(granted), pending=len(rows) - len(granted))
    return {"id": str(vault.pk), "key_version": version, "pending": sorted(set(rows) - set(granted))}


# ---------------------------------------------------------------------------- the user directory

def _permitted_users():
    """Active users who hold module_vault_enabled (themselves, by a group, or as superuser)."""
    codes = Permission.objects.using(DB).filter(codename=USE, content_type__app_label="progeo")
    return User.objects.using(DB).filter(is_active=True).filter(
        Q(is_superuser=True) | Q(user_permissions__in=codes) | Q(groups__permissions__in=codes)
    ).distinct()


def directory(request):
    """GET users/: who a vault can be shared with, and their public keys -
    for who shares: holders of module_vault_share and managers of a vault."""
    user = request.user
    if not holds_permission(user, SHARE) and not VaultMember.objects.using(DB).filter(
            user_id=user.pk, role=Role.MANAGER, vault__kind=Vault.Kind.SHARED).exists():
        raise forbidden("permission_required", "Missing required permissions", missing_permissions=[SHARE])
    users = list(_permitted_users().order_by("last_name", "first_name", "username"))
    keysets = _keysets(person.pk for person in users)
    return {"users": [{
        "user_id": person.pk,
        "username": person.username,
        "name": person.get_full_name(),
        "enrolled": person.pk in keysets,
        "keys": keys.public_keys(keysets[person.pk]) if person.pk in keysets else None,
    } for person in users]}


# ---------------------------------------------------------------------------- administration

def admin_overview(request):
    """GET admin/vaults/: every shared vault with its members - ids, roles
    and whether they hold the key. No name, no content: the administrator has
    no key either."""
    vaults = list(Vault.objects.using(DB).filter(kind=Vault.Kind.SHARED).order_by("created_at"))
    rows = list(VaultMember.objects.using(DB).filter(vault__kind=Vault.Kind.SHARED).order_by("-role", "created_at"))
    keysets = _keysets(row.user_id for row in rows)
    users = {user.pk: user for user in User.objects.using(DB).filter(pk__in=[row.user_id for row in rows])}
    items = dict(VaultItem.objects.using(DB).values_list("vault_id").annotate(count=Count("pk")))
    by_vault = {}
    for row in rows:
        by_vault.setdefault(row.vault_id, []).append(row)
    answer = []
    for vault in vaults:
        members = [_member_json(row, vault, keysets, users) for row in by_vault.get(vault.pk, [])]
        for entry in members:
            entry.pop("keys")
        holders = sum(1 for entry in members if entry["has_key"])
        answer.append({
            "id": str(vault.pk), "key_version": vault.key_version, "rotation_required": vault.rotation_required,
            "items": items.get(vault.pk, 0), "member_list": members, "keyholders": holders,
            # One person's master password away from losing the content.
            "single_keyholder": holders == 1, "orphaned": holders == 0,
        })
    return {"vaults": answer}


def _admin_vault(vault_id):
    vault = Vault.objects.using(DB).select_for_update().filter(pk=vault_id, kind=Vault.Kind.SHARED).first()
    if vault is None:
        raise not_found()
    return vault


def admin_remove_member(request, vault_id, user_id):
    """DELETE admin/vaults/<id>/members/<user>/: take a member's access away
    (someone left the company and no manager is at hand)."""
    with transaction.atomic(using=DB):
        vault = _admin_vault(vault_id)
        row = VaultMember.objects.using(DB).filter(vault_id=vault.pk, user_id=user_id).first()
        if row is None:
            raise not_found()
        return _remove(request, vault, row, by_admin=True)


def admin_set_role(request, vault_id, user_id, data):
    """PATCH admin/vaults/<id>/members/<user>/ {"role"}: change the role of
    an existing member - e.g. make a member manager when the only manager is
    gone. Never a new member, never a key."""
    role = _role(json_object(data).get("role"))
    with transaction.atomic(using=DB):
        vault = _admin_vault(vault_id)
        row = VaultMember.objects.using(DB).filter(vault_id=vault.pk, user_id=user_id).select_related("user").first()
        if row is None:
            raise not_found()
        if role != row.role:
            _set_role(request, vault, row, role)
    return _member_json(row, vault, _keysets([row.user_id]), {row.user_id: row.user}) | {"keys": None}


def admin_delete_orphan(request, vault_id):
    """DELETE admin/vaults/<id>/: only a vault nobody holds the key of any
    more - its content cannot be read by anyone."""
    with transaction.atomic(using=DB):
        vault = _admin_vault(vault_id)
        if keyholders(vault).exists():
            raise conflict("not_orphaned", "Someone holds this vault's key - only its managers delete it.")
        audit.record(Action.VAULT_DELETED, request, vault_id=vault.pk, items=vault.items.count(),
                     members=vault.members.count(), by_admin=True)
        vault.delete(using=DB)
    return {"deleted": True}


def may_admin(user) -> bool:
    return holds_permission(user, ADMIN)
