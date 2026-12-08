"""The endpoints of the password manager (docs/specs/password_manager.md),
under /v1/vault/ - only with VAULT_ENABLED.

Every request passes these gates, in this order (initial):
1. a login by header - JWT or DRF token. No session cookie: nothing here
   can be triggered by another site in the user's browser.
2. not a "log in as" login (staff impersonating a user): never in a vault.
3. the module permission, held for real (staff too): module_vault_enabled,
   the administration module_vault_admin.
4. a confirmed second factor (VAULT_REQUIRE_2FA).
5. an unlocked vault - the X-Vault-Session token of keys/unlock/ - for
   everything but the status, enrolling, unlocking and the administration.
Then the vault's own gates: member, role, key (vaults.py, items.py).

Answers: JSON, never cached (Cache-Control: no-store). Errors are
{"success": false, "code", "reason"} - clients act on the code."""

import uuid

from django.contrib.auth.models import User
from rest_framework.exceptions import AuthenticationFailed, NotAuthenticated, ParseError
from rest_framework.parsers import JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.authentication import JWTAuthentication

from progeo.authentication import ExpiringTokenAuthentication
from progeo.decorator import holds_permission
from progeo.helper import two_factor
from progeo.helper.basics import wlog
from progeo.middlewares import ImpersonationMiddleware
from progeo.vault import activity, audit, items, keys, policy, vaults
from progeo.vault.common import ADMIN, DB, SHARE, USE, VaultError, bad_request, forbidden, not_found
from progeo.vault.models import VaultAudit

# Refusals worth an audit entry: someone tried what they may not.
_AUDITED_REFUSALS = {"impersonation", "role_required", "permission_required"}


class _VaultView(APIView):
    # JWT first: its 401 carries WWW-Authenticate (else DRF answers 403).
    authentication_classes = [JWTAuthentication, ExpiringTokenAuthentication]
    parser_classes = [JSONParser]
    # Checked in initial() - the 403 names what is missing.
    permission_classes = []
    permission = USE
    two_factor = True
    unlocked = True

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        user = request.user
        if not getattr(user, "is_authenticated", False):
            raise NotAuthenticated()
        if ImpersonationMiddleware._impersonation(request._request) is not None:
            raise forbidden("impersonation", "Not allowed while logged in as another user.")
        if not holds_permission(user, self.permission):
            raise forbidden("permission_required", "Missing required permissions",
                            missing_permissions=[self.permission])
        if self.two_factor and policy.require_two_factor() and not two_factor.is_enabled(user):
            raise forbidden("two_factor_required", "The password manager needs two-factor authentication - set it up first.")
        if self.unlocked:
            request.vault_session = keys.session_for(request)

    def handle_exception(self, exc):
        if isinstance(exc, VaultError):
            if exc.status == 403 and exc.code in _AUDITED_REFUSALS:
                self._audit_refusal(exc)
            response = Response(exc.body(), status=exc.status)
            if exc.status == 429:
                response["Retry-After"] = str(exc.extra.get("retry_after", 1))
            return response
        if isinstance(exc, ParseError):
            return Response({"success": False, "code": "invalid_format", "reason": "Invalid JSON."}, status=400)
        if isinstance(exc, NotAuthenticated | AuthenticationFailed):
            response = super().handle_exception(exc)
            response.data = {"success": False, "code": "not_authenticated", "reason": "Please log in.",
                             **(response.data or {})}
            return response
        return super().handle_exception(exc)

    def _audit_refusal(self, exc):
        try:
            audit.record(VaultAudit.Action.DENIED, self.request, code=exc.code, method=self.request.method,
                         view=type(self).__name__)
        except Exception as error:  # noqa: BLE001 - the refusal stands, whatever the log does
            wlog(f"refusal not written to the audit log: {error!r}", tag="[VAULT]")

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        # Ciphertext and keys: not for any cache, the browser's included.
        response["Cache-Control"] = "no-store"
        response["Pragma"] = "no-cache"
        return response


class _AdminView(_VaultView):
    """The administration: module_vault_admin, a second factor - and no
    unlocked vault, an administrator needs no keys (and gets no content)."""

    permission = ADMIN
    unlocked = False


# ---------------------------------------------------------------------------- status and keys

class StatusView(_VaultView):
    """GET status/: what the client needs to start - is there a keyset, is
    this session unlocked, the policy, what the user may do."""

    two_factor = False
    unlocked = False

    def get(self, request):
        user = request.user
        keyset = keys.keyset_of(user)
        return Response({
            "enrolled": keyset is not None,
            "unlocked": keyset is not None and keys.is_unlocked(request),
            "two_factor_enabled": two_factor.is_enabled(user),
            "permissions": {"share": holds_permission(user, SHARE), "admin": holds_permission(user, ADMIN)},
            "fingerprint": keyset.fingerprint if keyset else None,
            "policy": policy.public(),
        })


class EnrollView(_VaultView):
    """POST keys/enroll/."""

    unlocked = False

    def post(self, request):
        return Response(keys.enroll(request, request.data), status=201)


class KdfView(_VaultView):
    """GET keys/kdf/: how this user's master key is derived - asked before an unlock."""

    unlocked = False

    def get(self, request):
        keyset = keys.keyset_of(request.user)
        if keyset is None:
            raise keys.not_enrolled()
        return Response({"kdf": keys.kdf_of(keyset)})


class UnlockView(_VaultView):
    """POST keys/unlock/."""

    unlocked = False

    def post(self, request):
        return Response(keys.unlock(request, request.data))


class LockView(_VaultView):
    """POST keys/lock/ - also with a session that ran out."""

    unlocked = False

    def post(self, request):
        return Response(keys.lock(request, request.data))


class PasswordView(_VaultView):
    """POST keys/password/."""

    def post(self, request):
        return Response(keys.change_password(request, request.data))


class ResetView(_VaultView):
    """POST keys/reset/ - without the master password (it is forgotten), with the login password."""

    unlocked = False

    def post(self, request):
        return Response(keys.reset_own(request, request.data))


class ActivityView(_VaultView):
    """GET activity/?before=&limit=: the user's unlocked sessions and the
    audit entries about them, newest first - who unlocked from where, wrong
    master passwords, fetched secrets (activity.py)."""

    def get(self, request):
        page = _audit_page(request, activity.own_entries(request.user.pk), activity.entry_shaper(request))
        return Response({"sessions": activity.sessions(request), **page})


class UsersView(_VaultView):
    """GET users/."""

    def get(self, request):
        return Response(vaults.directory(request))


# ---------------------------------------------------------------------------- vaults

class VaultsView(_VaultView):
    """GET / POST vaults/."""

    def get(self, request):
        return Response(vaults.list_vaults(request))

    def post(self, request):
        return Response(vaults.create_shared(request, request.data), status=201)


class VaultView(_VaultView):
    """GET / PATCH / DELETE vaults/<id>/."""

    def get(self, request, vault_id):
        return Response(vaults.detail(request, vault_id))

    def patch(self, request, vault_id):
        return Response(vaults.rename(request, vault_id, request.data))

    def delete(self, request, vault_id):
        return Response(vaults.delete(request, vault_id))


class MembersView(_VaultView):
    """POST vaults/<id>/members/."""

    def post(self, request, vault_id):
        return Response(vaults.add_member(request, vault_id, request.data), status=201)


class MemberView(_VaultView):
    """PATCH / DELETE vaults/<id>/members/<user>/."""

    def patch(self, request, vault_id, user_id):
        return Response(vaults.update_member(request, vault_id, int(user_id), request.data))

    def delete(self, request, vault_id, user_id):
        return Response(vaults.remove_member(request, vault_id, int(user_id)))


class RotateView(_VaultView):
    """POST vaults/<id>/rotate/."""

    def post(self, request, vault_id):
        return Response(vaults.rotate(request, vault_id, request.data))


class VaultAuditView(_VaultView):
    """GET vaults/<id>/audit/: the vault's audit entries, newest first - for its managers."""

    def get(self, request, vault_id):
        vault, member = vaults.membership(request.user, vault_id)
        vaults.require_role(member, vaults.Role.MANAGER)
        return Response(_audit_page(request, VaultAudit.objects.using(DB).filter(vault_id=vault.pk)))


# ---------------------------------------------------------------------------- items

class ItemsView(_VaultView):
    """GET / POST vaults/<id>/items/."""

    def get(self, request, vault_id):
        return Response(items.list_items(request, vault_id))

    def post(self, request, vault_id):
        return Response(items.create(request, vault_id, request.data), status=201)


class ItemView(_VaultView):
    """GET / PUT / DELETE items/<id>/."""

    def get(self, request, item_id):
        return Response(items.read(request, item_id))

    def put(self, request, item_id):
        return Response(items.update(request, item_id, request.data))

    def delete(self, request, item_id):
        return Response(items.delete(request, item_id))


class LookupView(_VaultView):
    """POST lookup/: the items for a login form."""

    def post(self, request):
        return Response(items.lookup(request, request.data))


# ---------------------------------------------------------------------------- administration

def _audit_page(request, entries, shape=audit.as_json):
    """Entries newest first: ?before=<id> pages back, ?limit= (100, at most 500)."""
    params = request.query_params
    try:
        limit = min(500, max(1, int(params.get("limit", 100))))
        before = int(params["before"]) if params.get("before") else None
    except ValueError:
        raise bad_request("invalid_format", "limit and before: numbers expected.") from None
    if before is not None:
        entries = entries.filter(pk__lt=before)
    page = list(entries.order_by("-id")[:limit + 1])
    return {"entries": [shape(entry) for entry in page[:limit]],
            "next_before": page[limit - 1].pk if len(page) > limit else None}


class AdminVaultsView(_AdminView):
    """GET admin/vaults/."""

    def get(self, request):
        return Response(vaults.admin_overview(request))


class AdminVaultView(_AdminView):
    """DELETE admin/vaults/<id>/ - only a vault nobody holds the key of."""

    def delete(self, request, vault_id):
        return Response(vaults.admin_delete_orphan(request, vault_id))


class AdminMemberView(_AdminView):
    """PATCH / DELETE admin/vaults/<id>/members/<user>/."""

    def patch(self, request, vault_id, user_id):
        return Response(vaults.admin_set_role(request, vault_id, int(user_id), request.data))

    def delete(self, request, vault_id, user_id):
        return Response(vaults.admin_remove_member(request, vault_id, int(user_id)))


def _target(user_id):
    user = User.objects.using(DB).filter(pk=user_id).first()
    if user is None:
        raise not_found()
    return user


class AdminUserResetView(_AdminView):
    """POST admin/users/<user>/reset/ {"confirm_lost_vaults"}: throw a user's
    keys away - they forgot the master password and have no login password
    to do it themselves, or the keys are compromised."""

    def post(self, request, user_id):
        confirm = isinstance(request.data, dict) and request.data.get("confirm_lost_vaults") is True
        return Response(keys.reset(request, _target(int(user_id)), confirm_lost=confirm))


class AdminUserSessionsView(_AdminView):
    """DELETE admin/users/<user>/sessions/: lock a user's vault everywhere."""

    def delete(self, request, user_id):
        target = _target(int(user_id))
        count = keys.revoke_sessions(target.pk)
        audit.record(VaultAudit.Action.SESSIONS_REVOKED, request, target_user_id=target.pk, sessions=count)
        return Response({"revoked": count})


class AdminAuditView(_AdminView):
    """GET admin/audit/?vault=&user=&action=&before=&limit=."""

    def get(self, request):
        params = request.query_params
        entries = VaultAudit.objects.using(DB).all()
        try:
            if params.get("vault"):
                entries = entries.filter(vault_id=uuid.UUID(params["vault"]))
            if params.get("user"):
                entries = entries.filter(user_id=int(params["user"]))
        except (ValueError, TypeError):
            raise bad_request("invalid_format", "vault: UUID, user: number expected.") from None
        if params.get("action"):
            entries = entries.filter(action=params["action"])
        return Response(_audit_page(request, entries))


class AdminAuditVerifyView(_AdminView):
    """GET admin/audit/verify/: walk the audit chain (audit.verify)."""

    def get(self, request):
        result = audit.verify()
        return Response({"ok": result.ok, "entries": result.entries, "broken_at": result.broken_at,
                         "reason": result.reason, "head": result.head})
