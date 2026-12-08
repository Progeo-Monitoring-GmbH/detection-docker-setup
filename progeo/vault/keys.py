"""A user's keys and the unlocked vault (docs/specs/password_manager.md,
"Schlüssel und Entsperren").

The master password never leaves the client. From it the client derives a
master key (Argon2id) and from that two keys (HKDF): one encrypts the
private keys, the other - the auth key - is what the server checks at an
unlock. The server stores a salted SHA-256 of the auth key: the key has 256
bits, so the hash needs no work factor of its own - guessing the password
costs one Argon2id per try either way.

An unlock answers with the encrypted private keys and a session token. Every
endpoint that hands out or changes vault data wants that token (header
X-Vault-Session) on top of the login: a stolen login alone opens nothing.
Wrong master passwords are counted on the keyset in the database - not in
the cache, a lost cache must not reset the count - and slow down, then lock.

An unlock names the browser it comes from (activity.py): one that never
unlocked this vault before is mailed to the user, and the answer tells the
client about the unlock before this one.
"""

import hashlib
import hmac
import secrets

from django.db import IntegrityError, transaction
from django.utils import timezone

from progeo.helper.basics import wlog
from progeo.vault import activity, audit, policy, protocol
from progeo.vault.common import DB, VaultError, bad_request, conflict, forbidden, json_object, now
from progeo.vault.models import Vault, VaultAudit, VaultKeyset, VaultMember, VaultSession

SESSION_HEADER = "X-Vault-Session"
Action = VaultAudit.Action

NOT_ENROLLED = "not_enrolled"


def not_enrolled():
    return VaultError(404, NOT_ENROLLED, "No keys yet - set a master password first.")


def locked():
    return forbidden("vault_locked", "The vault is locked - unlock it with the master password.")


def keyset_of(user):
    return VaultKeyset.objects.using(DB).filter(user_id=user.pk).first()


def public_keys(keyset) -> dict:
    """What others need to seal a key to this user and to verify a grant."""
    return {
        "suite": keyset.suite,
        "enc_public_key": keyset.enc_public_key,
        "sig_public_key": keyset.sig_public_key,
        "key_signature": keyset.key_signature,
        "fingerprint": keyset.fingerprint,
    }


def kdf_of(keyset) -> dict:
    return {"alg": keyset.kdf, "memory_kib": keyset.kdf_memory_kib, "iterations": keyset.kdf_iterations,
            "parallelism": keyset.kdf_parallelism, "salt": keyset.kdf_salt}


def _verifier(auth_salt: str, auth_key: bytes) -> str:
    return hashlib.sha256(bytes.fromhex(auth_salt) + auth_key).hexdigest()


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


# ---------------------------------------------------------------------------- enrolling

def enroll(request, data):
    """POST keys/enroll/: the user's first keys and the personal vault. The
    client made all of it; the server checks the shapes, the strength of the
    key derivation and that the signing key vouches for the encryption key."""
    from progeo.vault import vaults

    user = request.user
    data = json_object(data)
    kdf = protocol.kdf(data.get("kdf"))
    auth_key = protocol.auth_key(data.get("auth_key"))
    suite = protocol.suite(data.get("suite"))
    enc_public = protocol.enc_public_key(data.get("enc_public_key"), suite)
    sig_public = protocol.sig_public_key(data.get("sig_public_key"))
    key_signature = protocol.signature(data.get("key_signature"), "key_signature")
    if not protocol.verify_signature(sig_public, protocol.key_binding_message(user.pk, suite, enc_public), key_signature):
        raise bad_request("invalid_signature", "key_signature: does not verify.")
    protected = protocol.encrypted(data.get("protected_private_keys"), "protected_private_keys",
                                   policy.MAX_PRIVATE_KEYS_BYTES)
    claimed = activity.claim(data)
    auth_salt = secrets.token_hex(16)
    try:
        with transaction.atomic(using=DB):
            if VaultKeyset.objects.using(DB).filter(user_id=user.pk).exists():
                raise conflict("already_enrolled", "This user has keys already.")
            keyset = VaultKeyset.objects.using(DB).create(
                user_id=user.pk,
                kdf=kdf["alg"], kdf_memory_kib=kdf["memory_kib"], kdf_iterations=kdf["iterations"],
                kdf_parallelism=kdf["parallelism"], kdf_salt=kdf["salt"],
                auth_salt=auth_salt, auth_verifier=_verifier(auth_salt, auth_key),
                suite=suite, enc_public_key=enc_public, sig_public_key=sig_public, key_signature=key_signature,
                fingerprint=protocol.fingerprint(suite, sig_public, enc_public),
                protected_private_keys=protected,
            )
            audit.record(Action.KEYS_ENROLLED, request, suite=suite, kdf_memory_kib=kdf["memory_kib"],
                         kdf_iterations=kdf["iterations"], **claimed.detail())
            vaults.create(request, keyset, data.get("personal_vault"), Vault.Kind.PERSONAL)
            # The browser the master password was chosen in is known from the start.
            activity.seen(request, claimed)
    except IntegrityError:
        # Two enrollments at once: the second finds the first one's row.
        raise conflict("already_enrolled", "This user has keys already.") from None
    return {"enrolled": True, **public_keys(keyset)}


# ---------------------------------------------------------------------------- the master password

def _check_auth_key(request, auth_key: bytes, claimed=None):
    """The user's keyset if `auth_key` is the right one. A wrong one is
    counted and written to the audit log - committed before the refusal is
    raised - and too many of them wait, then lock: then even the right key
    is refused, unchecked and uncounted. The lock is mailed to the user."""
    user = request.user
    refusal = None
    lock = False
    with transaction.atomic(using=DB):
        keyset = VaultKeyset.objects.using(DB).select_for_update().filter(user_id=user.pk).first()
        if keyset is None:
            raise not_enrolled()
        current = now()
        wait = max(keyset.locked_until - current,
                   keyset.last_failed_at + policy.unlock_backoff_seconds(keyset.failed_unlocks) - current)
        if wait > 0:
            refusal = VaultError(429, "unlock_throttled", "Too many wrong master passwords - try again later.",
                                 retry_after=wait)
        elif hmac.compare_digest(_verifier(keyset.auth_salt, auth_key), keyset.auth_verifier):
            if keyset.failed_unlocks or keyset.locked_until:
                keyset.failed_unlocks = keyset.last_failed_at = keyset.locked_until = 0
                keyset.save(using=DB, update_fields=["failed_unlocks", "last_failed_at", "locked_until"])
        else:
            keyset.failed_unlocks += 1
            keyset.last_failed_at = current
            lock = keyset.failed_unlocks >= policy.unlock_max_failures()
            if lock:
                keyset.locked_until = current + policy.unlock_lock_seconds()
                # After the lock the waiting starts where it was, not with free tries.
                keyset.failed_unlocks = policy.unlock_free_failures()
                wlog(f"user {user.pk}: locked for {policy.unlock_lock_seconds()}s after wrong master passwords",
                     tag="[VAULT]")
            keyset.save(using=DB, update_fields=["failed_unlocks", "last_failed_at", "locked_until"])
            audit.record(Action.UNLOCK_LOCKED if lock else Action.UNLOCK_FAILED, request,
                         **(claimed.detail() if claimed else {}))
            refusal = forbidden("unlock_failed", "Wrong master password.")
    if lock:
        activity.notify(user, "unlock_locked", request, minutes=max(1, round(policy.unlock_lock_seconds() / 60)))
    if refusal is not None:
        raise refusal
    return keyset


def unlock(request, data):
    """POST keys/unlock/ {"auth_key", "device", "client"}: the encrypted
    private keys and a session token - shown once, stored as its hash - and
    what the user should know about the unlocks before this one (`activity`)."""
    from progeo.helper.login_throttle import client_ip

    data = json_object(data)
    auth_key = protocol.auth_key(data.get("auth_key"))
    claimed = activity.claim(data)
    keyset = _check_auth_key(request, auth_key, claimed)
    token = secrets.token_urlsafe(32)
    current = now()
    with transaction.atomic(using=DB):
        before = activity.before_unlock(request.user.pk, claimed)
        device, new_device = activity.seen(request, claimed)
        VaultSession.objects.using(DB).filter(user_id=request.user.pk, expires_at__lte=current).delete()
        VaultSession.objects.using(DB).create(
            user_id=request.user.pk, token_hash=_token_hash(token), created_at=current, last_used_at=current,
            expires_at=current + policy.session_max_seconds(), ip=client_ip(request)[:64],
            user_agent=(request.headers.get("User-Agent") or "")[:255], device=device,
        )
        audit.record(Action.UNLOCKED, request, new_device=new_device, **claimed.detail())
    if new_device:
        activity.notify(request.user, "new_device", request, extension=claimed.client == "extension")
    return {
        "session": token,
        "idle_seconds": policy.session_idle_seconds(),
        "expires_in": policy.session_max_seconds(),
        "user_id": request.user.pk,
        "kdf": kdf_of(keyset),
        "protected_private_keys": keyset.protected_private_keys,
        "activity": {"new_device": new_device, **before},
        **public_keys(keyset),
    }


def session_for(request):
    """The unlocked session of the request's token - or the vault is locked:
    no token, an unknown one, another user's, one idle for too long or past
    its lifetime (those are deleted)."""
    token = request.headers.get(SESSION_HEADER) or ""
    if not token or len(token) > 128:
        raise locked()
    session = VaultSession.objects.using(DB).filter(token_hash=_token_hash(token), user_id=request.user.pk).first()
    if session is None:
        raise locked()
    current = now()
    if current >= session.expires_at or current - session.last_used_at >= policy.session_idle_seconds():
        session.delete(using=DB)
        raise locked()
    if current != session.last_used_at:
        VaultSession.objects.using(DB).filter(pk=session.pk).update(last_used_at=current)
    return session


def is_unlocked(request) -> bool:
    try:
        session_for(request)
    except VaultError:
        return False
    return True


def revoke_sessions(user_id, keep=None) -> int:
    sessions = VaultSession.objects.using(DB).filter(user_id=user_id)
    if keep is not None:
        sessions = sessions.exclude(pk=keep.pk)
    count, _ = sessions.delete()
    return count


def lock(request, data):
    """POST keys/lock/: end this session ({"all": true}: every session of the user)."""
    everywhere = isinstance(data, dict) and data.get("all") is True
    token = request.headers.get(SESSION_HEADER) or ""
    with transaction.atomic(using=DB):
        sessions = VaultSession.objects.using(DB).filter(user_id=request.user.pk)
        if not everywhere:
            sessions = sessions.filter(token_hash=_token_hash(token))
        count, _ = sessions.delete()
        if count:
            audit.record(Action.LOCKED, request, sessions=count)
    return {"locked": True, "sessions": count}


def change_password(request, data):
    """POST keys/password/: a new master password - new derivation, new auth
    key, the same private keys encrypted anew by the client. Needs the
    current auth key again; every other session ends, and no other browser
    counts as known any more."""
    data = json_object(data)
    current_key = protocol.auth_key(data.get("auth_key"))
    kdf = protocol.kdf(data.get("kdf"))
    new_key = protocol.auth_key(data.get("new_auth_key"), "new_auth_key")
    protected = protocol.encrypted(data.get("protected_private_keys"), "protected_private_keys",
                                   policy.MAX_PRIVATE_KEYS_BYTES)
    keyset = _check_auth_key(request, current_key)
    if kdf["salt"] == keyset.kdf_salt:
        raise bad_request("invalid_format", "kdf.salt: a new salt for a new master password.")
    auth_salt = secrets.token_hex(16)
    with transaction.atomic(using=DB):
        VaultKeyset.objects.using(DB).filter(pk=keyset.pk).update(
            kdf=kdf["alg"], kdf_memory_kib=kdf["memory_kib"], kdf_iterations=kdf["iterations"],
            kdf_parallelism=kdf["parallelism"], kdf_salt=kdf["salt"],
            auth_salt=auth_salt, auth_verifier=_verifier(auth_salt, new_key),
            protected_private_keys=protected, password_changed_at=timezone.now(), updated_at=timezone.now(),
        )
        ended = revoke_sessions(request.user.pk, keep=request.vault_session)
        activity.forget_devices(request.user.pk, keep_id=request.vault_session.device_id)
        audit.record(Action.PASSWORD_CHANGED, request, sessions_ended=ended, kdf_memory_kib=kdf["memory_kib"],
                     kdf_iterations=kdf["iterations"])
    activity.notify(request.user, "password_changed", request)
    return {"changed": True, "sessions_ended": ended}


# ---------------------------------------------------------------------------- reset

def reset(request, target, confirm_lost=False):
    """Throw the keys of `target` away (the master password is forgotten, or
    the keys are compromised). What only those keys could open is gone: the
    personal vault, and shared vaults nobody else holds the key of - the
    latter only with `confirm_lost`. The memberships stay, pending: a manager
    hands the vault keys to the new keys. Vaults the old keys could open are
    marked for rotation."""
    from progeo.vault import vaults

    with transaction.atomic(using=DB):
        keyset = VaultKeyset.objects.using(DB).select_for_update().filter(user_id=target.pk).first()
        if keyset is None:
            raise not_enrolled()
        held = list(
            VaultMember.objects.using(DB).filter(user_id=target.pk, vault__kind=Vault.Kind.SHARED)
            .exclude(wrapped_key="").select_related("vault")
        )
        lost = [member.vault for member in held
                if not vaults.keyholders(member.vault).exclude(user_id=target.pk).exists()]
        if lost and not confirm_lost:
            raise conflict("sole_keyholder", "Nobody else holds the key of these vaults - their content would be lost.",
                           vaults=[str(vault.pk) for vault in lost])
        # The ids first: a deleted row has none any more.
        lost_ids = [vault.pk for vault in lost]
        kept = [member.vault_id for member in held if member.vault_id not in lost_ids]
        for vault in lost:
            audit.record(Action.VAULT_LOST, request, vault_id=vault.pk, target_user_id=target.pk,
                         items=vault.items.count())
            vault.delete(using=DB)
        Vault.objects.using(DB).filter(kind=Vault.Kind.PERSONAL, owner_id=target.pk).delete()
        Vault.objects.using(DB).filter(pk__in=kept).update(rotation_required=True)
        VaultMember.objects.using(DB).filter(user_id=target.pk).update(**vaults.NO_KEY)
        sessions = revoke_sessions(target.pk)
        activity.forget_devices(target.pk)
        keyset.delete(using=DB)
        audit.record(Action.KEYS_RESET, request, target_user_id=target.pk, by_admin=target.pk != request.user.pk,
                     vaults_lost=len(lost), vaults_pending=len(kept), sessions_ended=sessions)
    own = target.pk == request.user.pk
    # An administrator's browser is not where the user's vault was used from.
    activity.notify(target, "keys_reset", request if own else None, by_admin=not own)
    return {"reset": True, "vaults_lost": [str(pk) for pk in lost_ids], "vaults_pending": [str(pk) for pk in kept]}


def reset_own(request, data):
    """POST keys/reset/ {"password", "confirm_lost_vaults"}: with the login
    password - the one thing a stolen session does not have. Wrong ones count
    as failed logins (helper/login_throttle.py)."""
    from progeo.helper import login_throttle

    data = json_object(data)
    user = request.user
    if not user.has_usable_password():
        raise forbidden("reauth_unavailable", "This account has no password - an administrator has to reset the vault.")
    name = user.email or user.username
    wait = login_throttle.retry_after(name, request)
    if wait:
        raise VaultError(429, "login_throttled", "Too many failed attempts - try again later.", retry_after=wait)
    password = data.get("password")
    if not isinstance(password, str) or not user.check_password(password):
        login_throttle.record_failure(name, request)
        raise forbidden("wrong_password", "Wrong password.")
    return reset(request, user, confirm_lost=data.get("confirm_lost_vaults") is True)
