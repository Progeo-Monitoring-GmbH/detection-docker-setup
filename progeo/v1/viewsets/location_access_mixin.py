"""LocationViewSet: who may see a location - the Rechte tab's access rules,
invitations and the members of the location's account."""
from django.contrib.auth.models import User
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db.models import Q
from rest_framework.decorators import action
from rest_framework.response import Response

from progeo.decorator import (
    has_module_permissions,
    holds_permission,
    permission_denied_response,
    require_module_permissions,
)
from progeo.helper import account_members
from progeo.helper.account_db import account_db
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.demo import DEMO_PERMISSION, is_demo_user
from progeo.helper.location_access import is_account_member, is_staff_admin
from progeo.helper.project_db_signals import ensure_users_in
from progeo.helper.project_dbs import location_db
from progeo.v1.models import (
    CUSTOMER_ADMIN_PERMISSION,
    ProgeoAccess,
    ProgeoLocation,
    UserProfile,
)
from progeo.v1.serializers import ProgeoAccessSerializer
from progeo.v1.viewsets.location_common import as_bool


def _staff_user_ids(user_ids) -> set:
    """The ids among `user_ids` of ProGeo staff - is_staff or is_superuser."""
    return set(
        User.objects.filter(Q(is_staff=True) | Q(is_superuser=True), pk__in=set(user_ids)).values_list("pk", flat=True)
    )


def _account_customer_admin(user, account) -> bool:
    """Is `user` a customer admin (module_customer_admin_enabled) who is a
    member of `account`? They manage the customers of their account. No staff
    shortcut - the answer for staff "as a normal user" (view as user), see
    can_grant_account_as_customer in access()."""
    return bool(
        account is not None
        and account_members.is_customer_admin(user)
        and account.users.filter(pk=user.pk).exists()
    )


def _may_manage_account(user, account) -> bool:
    """May `user` change who belongs to `account` from the Rechte tab - grant
    its scope ("All objects of <account>": access/invite with scope "account",
    access/account-member) and take members out (Revoke)? Staff, and customer
    admins who are members of it - plain account members (even a Kundenadmin
    with module_locations_edit) not. Another customer admin only staff take
    out (helper/account_members.account_change_refusal)."""
    return is_staff_admin(user) or _account_customer_admin(user, account)


def _account_scope_refusal(user, account):
    """The 403 for granting the account scope without _may_manage_account - None if allowed."""
    if _may_manage_account(user, account):
        return None
    missing = [] if account_members.is_customer_admin(user) else [CUSTOMER_ADMIN_PERMISSION]
    if account is None or not account.users.filter(pk=user.pk).exists():
        missing.append("account_member")
    return permission_denied_response(missing)


def is_customer_admin(user) -> bool:
    """Kundenadmin or ProGeo staff (frontend roleModel.ts): may add people to
    a location. Customers need module_locations_edit or the customer admin
    permission (module_customer_admin_enabled - they manage the users of
    their account anyway) - Kundennutzer (view-only) never add anyone. The
    single actions still need their own permissions (module_notifications_add,
    module_user_invitable, module_user_revokable)."""
    return (
        is_staff_admin(user)
        or has_module_permissions(user, "module_locations_edit")
        or has_module_permissions(user, CUSTOMER_ADMIN_PERMISSION)
    )

class LocationAccessMixin:
    """The access actions of LocationViewSet (/v1/location/<pk>/access/...).
    The location lookups (_location) are the viewset's."""

    @require_module_permissions("module_notifications_enabled")
    @action(detail=True, url_path="access", methods=["GET", "POST"])
    def access(self, request, pk=None, *args, **kwargs):
        """Notification access rules (ProgeoAccess) of one location.

        GET  -> {"access": [...], "users": [{id, username, email, mobile}...],
                 "staff_users": [{id, username, email}...],
                 "members": [...], "can_grant_account",
                 "can_grant_account_as_customer", "can_invite", ...}
               (requires module_notifications_enabled). "users" are all active
               customer users (Verwaltung picker) and "staff_users" ProGeo staff (Objektleitung
               candidates, Einstellungen) - both for staff only, both are
               assigned the same way, via a POST below. "members" is everyone
               with access to this location (Rechte tab): account members
               (access "account" - all locations of the account) and
               single-access users (access "single" - a ProgeoAccess row for
               this location only), each with their notification rule; ProGeo
               staff (access "staff") only for staff viewers. There is no
               list of further users to pick from: customers add people by
               email address (access/invite) - a picker exposed the users of
               every customer sharing the account. The address field
               completes typed text via access/candidates (a few matches).
               "can_grant_account": may the viewer invite with the account
               scope ("All objects of <account>") - staff and customer admins
               (module_customer_admin_enabled) who are members of the account,
               no plain members (_may_manage_account).
               "can_grant_account_as_customer" is the same without the staff
               shortcut: what the frontend uses in "view as normal user",
               where the backend still answers as staff.
        POST -> create (module_notifications_add) or update an existing rule
                (module_notifications_edit): body {user_id, transport, type}
                or {id, transport, type, user_id?}. transport/type are the
                ProgeoAccess bitmask ints. Optional "objektleitung" flags the
                rule as an Objektleitung assignment, optional "site_photos"
                lets its user see the site photos (both staff only). Instead of user_id, staff
                may send {email, transport, type} to assign an Objektleitung
                by email address (see _objektleitung_user).
        """
        location, account = self._location(request, pk)
        db_name = location_db(location, account)

        if request.method == "GET":
            viewer = request.user
            is_staff = is_staff_admin(viewer)
            # Who manages the access of this location sees everyone's contact
            # data - customer admins always; everyone else only their own rule
            # and the assigned Objektleitung - not the other customers'
            # mail/mobile/last login.
            manages = (
                has_module_permissions(viewer, "module_notifications_edit")
                or has_module_permissions(viewer, "module_notifications_add")
                # module_customer_admin_enabled (not this module's is_customer_admin: the Kundenadmin role).
                or account_members.is_customer_admin(viewer)
            )
            rows = list(
                ProgeoAccess.objects.using(db_name)
                .filter(location=location)
                .select_related("user")
                .order_by("id")
            )
            if not is_staff:
                # ProGeo staff are hidden from customers - except the staff
                # assigned as Objektleitung (their contact for the object).
                # A staff member's own notification rule stays staff-only.
                staff_ids = _staff_user_ids({rule.user_id for rule in rows if rule.user_id})
                rows = [rule for rule in rows if rule.user_id not in staff_ids or rule.objektleitung]
            if not manages:
                rows = [rule for rule in rows if rule.user_id == viewer.pk or rule.objektleitung]
            users = []
            # Staff only (Verwaltung "Berechtigungen" picker): every active
            # customer user - not just the account's members, as customers
            # mostly get single locations (ProgeoAccess) and are no members.
            # ProGeo staff and the read-only demo users are left out. Nothing
            # a customer may see: it would list every other customer.
            if is_staff:
                candidates = (
                    User.objects.filter(is_active=True, is_staff=False, is_superuser=False)
                    .exclude(user_permissions__codename=DEMO_PERMISSION)
                    .exclude(groups__permissions__codename=DEMO_PERMISSION)
                    .select_related("profile")
                    .distinct()
                    .order_by("last_name", "first_name", "username")
                )
                for user in candidates:
                    profile = getattr(user, "profile", None)
                    users.append({
                        "id": user.id,
                        "username": user.username,
                        "first_name": user.first_name,
                        "last_name": user.last_name,
                        "email": user.email,
                        "mobile": profile.mobile if profile is not None else None,
                        "messenger": profile.messenger if profile is not None and profile.messenger_address() else None,
                    })
            # The staff list (Objektleitung picker) is for staff only - and
            # the public demo user must not learn who ProGeo's staff are.
            include_staff = not is_demo_user(viewer)
            staff_users = [
                {"id": user.id, "username": user.username, "email": user.email}
                for user in User.objects.filter(is_staff=True).order_by("username")
            ] if is_staff else []
            # Only staff see ProGeo staff in the Rechte tab - customers not even
            # the Objektleitung (their contact stays in "access" for the
            # Einstellungen tab).
            members = self._access_members(location, account, rows, include_staff=include_staff and is_staff)
            if not manages:
                members = [
                    member for member in members
                    if member["user_id"] == viewer.pk or member["access"] == "staff"
                ]
            return RequestSuccess({
                "access": ProgeoAccessSerializer(rows, many=True).data,
                "users": users,
                "staff_users": staff_users,
                "members": members,
                # The account scope of "Nutzer hinzufuegen": staff and customer admins of the account.
                "can_grant_account": _may_manage_account(viewer, account),
                # The same without the staff shortcut ("view as normal user" in the frontend).
                "can_grant_account_as_customer": _account_customer_admin(viewer, account),
                # "Nutzer hinzufuegen" (access/invite): customer admins and staff only.
                "can_invite": is_customer_admin(viewer)
                and has_module_permissions(viewer, "module_notifications_add")
                and holds_permission(viewer, "module_user_invitable"),
                # Revoke at all (module_user_revokable), account members too
                # (access/delete {user_id, scope: "account"}).
                "can_revoke": holds_permission(viewer, "module_user_revokable"),
                "can_revoke_account": _may_manage_account(viewer, account)
                and holds_permission(viewer, "module_user_revokable"),
                # "All objects of <account> (n objects)" - the scope an account membership grants.
                "account": {
                    "id": account.pk,
                    "name": account.name,
                    "location_count": ProgeoLocation.objects.using(account_db(account)).filter(account=account).count(),
                },
            })

        # Mutations need the dedicated edit/add permissions (creating a rule
        # with a new user = add, changing an existing rule = edit) - except
        # for the requester's own rule: everyone sets how they themselves are
        # notified about a location they see.
        is_update = bool(request.data.get("id"))
        required = "module_notifications_edit" if is_update else "module_notifications_add"
        if not self._is_own_rule_change(request, location, db_name) and not has_module_permissions(
            request.user, required
        ):
            return permission_denied_response([required])

        access_id = request.data.get("id")
        user_id = request.data.get("user_id")
        email = (request.data.get("email") or "").strip()
        objektleitung = request.data.get("objektleitung")
        site_photos = request.data.get("site_photos")
        if (objektleitung is not None or site_photos is not None) and not is_staff_admin(request.user):
            # Assigning the Objektleitung and who sees the site photos is
            # ProGeo's job (Einstellungen tab / Rechte).
            return permission_denied_response(["staff"])
        if email and not access_id and user_id is None:
            user, error = self._objektleitung_user(request, email)
            if error:
                return error
            user_id = user.id
            objektleitung = True
        # A ProgeoAccess row grants visibility of the location (single-access),
        # so the user must be someone the requester may hand access to.
        elif user_id is not None and not self._may_grant_access(request, location, account, user_id):
            return RequestFailed({"reason": "User not found"})
        if access_id:
            rule = ProgeoAccess.objects.using(db_name).filter(pk=access_id, location=location).first()
            if not rule:
                return RequestFailed({"reason": "Access rule not found"})
            # Staff rules are hidden from customers - and not theirs to change.
            if not is_staff_admin(request.user) and _staff_user_ids({rule.user_id, user_id or rule.user_id}):
                return RequestFailed({"reason": "Access rule not found"})
        else:
            if not user_id:
                return RequestFailed({"reason": "user_id required to create an access rule"})
            if not is_staff_admin(request.user) and _staff_user_ids({user_id}):
                return RequestFailed({"reason": "User not found"})
            rule = (
                ProgeoAccess.objects.using(db_name)
                .filter(location=location, user_id=user_id)
                .first()
                or ProgeoAccess(location=location)
            )

        if user_id is not None:
            rule.user_id = user_id
        if request.data.get("transport") is not None:
            try:
                rule.transport = int(request.data.get("transport"))
            except (TypeError, ValueError):
                return RequestFailed({"reason": "transport must be an integer"})
        if request.data.get("type") is not None:
            try:
                rule.type = int(request.data.get("type"))
            except (TypeError, ValueError):
                return RequestFailed({"reason": "type must be an integer"})
        if objektleitung is not None:
            try:
                rule.objektleitung = as_bool(objektleitung)
            except ValueError:
                return RequestFailed({"reason": "objektleitung must be a boolean"})
        if site_photos is not None:
            try:
                rule.site_photos = as_bool(site_photos)
            except ValueError:
                return RequestFailed({"reason": "site_photos must be a boolean"})
        # A user created just now (Objektleitung by email) is mirrored into
        # the project database only after the commit.
        ensure_users_in(db_name, [rule.user_id])
        rule.save(using=db_name)
        return RequestSuccess({"access": ProgeoAccessSerializer(rule).data})

    @staticmethod
    def _is_own_rule_change(request, location, db_name) -> bool:
        """Does this access POST only set the requester's own notification
        rule (channel/type) - {id: <own rule>} or {user_id: <self>}? Never
        the Objektleitung flag or the site photo right, never by email, never
        for someone else."""
        data = request.data
        if data.get("email") or data.get("objektleitung") is not None or data.get("site_photos") is not None:
            return False
        own_id = request.user.pk
        user_id = data.get("user_id")
        if user_id is not None:
            try:
                if int(user_id) != own_id:
                    return False
            except (TypeError, ValueError):
                return False
        access_id = data.get("id")
        if access_id:
            return ProgeoAccess.objects.using(db_name).filter(pk=access_id, location=location, user_id=own_id).exists()
        return user_id is not None

    @staticmethod
    def _objektleitung_user(request, email):
        """Objektleitung by email address (Einstellungen tab): the existing
        account with that email, or a new customer account without a usable
        password, whose ProgeoAccess rule keeps the email notifications going
        to that address. Staff only, like assigning staff users.
        Returns (user, None) or (None, error response)."""
        if not is_staff_admin(request.user):
            return None, permission_denied_response(["staff"])
        email = email.lower()
        try:
            validate_email(email)
        except ValidationError:
            return None, RequestFailed({"reason": "invalid email address"})
        matches = list(User.objects.filter(email__iexact=email).order_by("pk")[:2])
        if len(matches) > 1:
            return None, RequestFailed({"reason": "Several accounts use this email address"})
        if matches:
            return matches[0], None
        if len(email) > User._meta.get_field("username").max_length:
            return None, RequestFailed({"reason": "email address too long"})
        if User.objects.filter(username__iexact=email).exists():
            return None, RequestFailed({"reason": f"Username '{email}' already exists"})
        user = User(username=email, email=email, is_staff=False, is_superuser=False, is_active=True)
        user.set_unusable_password()
        user.save()
        # The new account starts in the language of the staff member creating it.
        from progeo.helper.user_provisioning import creator_language, start_in_language

        start_in_language(user, creator_language(request.user, request))
        return user, None

    @staticmethod
    def _user_contact(user):
        profile = getattr(user, "profile", None)
        return {
            "user_id": user.id,
            "username": user.username,
            "full_name": user.get_full_name() or None,
            "email": user.email or None,
            "mobile": profile.mobile if profile is not None else None,
            # The user's messenger (signal/whatsapp/matrix) when it has an address.
            "messenger": profile.messenger if profile is not None and profile.messenger_address() else None,
            "last_login": user.last_login,
        }

    @classmethod
    def _access_members(cls, location, account, rules, include_staff=True):
        """Everyone with access to `location`: account members (multi-access)
        first, then single-access ProgeoAccess users, then ProGeo staff (who
        see every location). A member can also have a rule - then `single` is
        True. A staff member's rule is their Objektleitung assignment."""
        rules_by_user = {rule.user_id: rule for rule in rules if rule.user_id}
        members = []
        seen = set()
        account_users = list(account.users.filter(is_staff=False, is_superuser=False).order_by("username"))
        # Another customer admin only staff take out of the account (helper/account_members.py).
        customer_admins = account_members.customer_admin_ids(user.id for user in account_users)
        for user in account_users:
            rule = rules_by_user.get(user.id)
            members.append({
                **cls._user_contact(user),
                "access": "account",
                "customer_admin": user.id in customer_admins,
                "single": rule is not None,
                "rule": ProgeoAccessSerializer(rule).data if rule else None,
            })
            seen.add(user.id)
        single_users = User.objects.filter(
            pk__in=set(rules_by_user) - seen, is_staff=False, is_superuser=False
        ).order_by("username")
        for user in single_users:
            members.append({
                **cls._user_contact(user),
                "access": "single",
                "single": True,
                "rule": ProgeoAccessSerializer(rules_by_user[user.id]).data,
            })
        staff = User.objects.filter(Q(is_staff=True) | Q(is_superuser=True), is_active=True).order_by("username")
        for user in staff if include_staff else []:
            rule = rules_by_user.get(user.id)
            members.append({
                **cls._user_contact(user),
                "access": "staff",
                "single": rule is not None,
                "rule": ProgeoAccessSerializer(rule).data if rule else None,
            })
        return members

    @classmethod
    def _may_grant_access(cls, request, location, account, user_id):
        try:
            user_id = int(user_id)
        except (TypeError, ValueError):
            return False
        if account.users.filter(pk=user_id).exists():
            return True
        if ProgeoAccess.objects.using(location_db(location, account)).filter(location=location, user_id=user_id).exists():
            return True
        # Anyone else only by staff (Verwaltung; Objektleitung and their own
        # notifications). Customers can't hand access to a user id: they
        # invite by email address (access/invite) - picking from user ids
        # let them reach the users of every customer sharing the account.
        return is_staff_admin(request.user) and User.objects.filter(pk=user_id, is_active=True).exists()

    @require_module_permissions("module_notifications_enabled", "module_notifications_add")
    @action(detail=True, url_path="access/account-member", methods=["POST"])
    def access_account_member(self, request, pk=None, *args, **kwargs):
        """Grant multi-access: add a user to this location's Account, i.e. to
        every location of that account. POST {"user_id": N}. Only staff and
        customer admins (module_customer_admin_enabled) who are members of
        that account may do this (_may_manage_account, like the account scope
        of access/invite), and customers only for users who already have
        access to this location (single access) - new people come in by
        email (access/invite). Taking members out: access/delete."""
        location, account = self._location(request, pk)
        is_staff = is_staff_admin(request.user)
        if (refusal := _account_scope_refusal(request.user, account)) is not None:
            return refusal
        try:
            user_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "user_id required"})
        user = User.objects.filter(pk=user_id, is_active=True).first()
        allowed = user is not None and not _staff_user_ids({user_id}) and (
            is_staff
            or account.users.filter(pk=user_id).exists()
            or ProgeoAccess.objects.using(location_db(location, account))
            .filter(location=location, user_id=user_id)
            .exists()
        )
        if not allowed:
            return RequestFailed({"reason": "User not found"})
        account.users.add(user)
        return RequestSuccess({"user_id": user.id, "account": account.id})

    @require_module_permissions("module_notifications_enabled", "module_notifications_add")
    @action(detail=True, url_path="access/invite", methods=["POST"])
    def access_invite(self, request, pk=None, *args, **kwargs):
        """"Nutzer hinzufügen" by email address (helper/location_invites.py).
        POST {"email", "scope": "single"|"account", "first_name"?, "last_name"?}
        -> {"status": "granted"|"invited"|"already"|"staff"}.
        Customer admins (module_locations_edit) and staff only - never
        Kundennutzer; "account" (all locations of the location's account)
        only for staff and customer admins (module_customer_admin_enabled)
        who are members of that account - not for plain members
        (_may_manage_account, GET access/ "can_grant_account")."""
        from progeo.helper.location_invites import (
            InviteError,
            invite_to_location,
            take_invite_slot,
        )

        location, account = self._location(request, pk)
        user = request.user
        if not is_customer_admin(user):
            return permission_denied_response(["module_locations_edit"])
        if not holds_permission(user, "module_user_invitable"):
            return permission_denied_response(["module_user_invitable"])
        scope = str(request.data.get("scope") or "single")
        if scope == "account" and (refusal := _account_scope_refusal(user, account)) is not None:
            return refusal
        if not take_invite_slot(user):
            return Response({"success": False, "reason": "Too many invitations - please try again later"}, status=429)
        try:
            result = invite_to_location(
                user, location, account, request.data.get("email"), scope=scope,
                first_name=str(request.data.get("first_name") or "").strip(),
                last_name=str(request.data.get("last_name") or "").strip(),
            )
        except InviteError as exc:
            return RequestFailed({"reason": str(exc)})
        return RequestSuccess({"status": result})

    @require_module_permissions("module_notifications_enabled", "module_notifications_add")
    @action(detail=True, url_path="access/candidates", methods=["GET"])
    def access_candidates(self, request, pk=None, *args, **kwargs):
        """The suggestions of the "Nutzer hinzufügen" address field:
        GET ?q=<text> -> {"users": [{id, email, first_name, last_name}...]}
        (helper/location_invites.invite_candidates: staff every customer,
        customers the users of their own accounts). Who may invite here only."""
        from progeo.helper.location_invites import invite_candidates

        location, account = self._location(request, pk)
        user = request.user
        if not is_customer_admin(user):
            return permission_denied_response(["module_locations_edit"])
        if not holds_permission(user, "module_user_invitable"):
            return permission_denied_response(["module_user_invitable"])
        return RequestSuccess({"users": invite_candidates(user, location, account, request.query_params.get("q"))})

    @require_module_permissions("module_notifications_enabled")
    @action(detail=True, url_path="access/delete", methods=["POST"])
    def access_delete(self, request, pk=None, *args, **kwargs):
        """Revoke access to the location:

        - POST {"id": <access_id>}: delete a single-access rule
          (module_notifications_edit, or a customer admin of the account).
        - POST {"user_id": N, "scope": "account"}: take an account member out
          of the location's account - staff anyone but ProGeo staff, customer
          admins of that account its customers (not themselves, not another
          customer admin - helper/account_members.py). Their rules on the
          account's locations go too: they would leave them single access to
          every object whose notifications they had set.
        """
        location, account = self._location(request, pk)
        viewer = request.user
        # Revoking - single access or an account membership - needs module_user_revokable.
        if not holds_permission(viewer, "module_user_revokable"):
            return permission_denied_response(["module_user_revokable"])
        if str(request.data.get("scope") or "") == "account":
            return self._revoke_account_member(request, account)
        if not (has_module_permissions(viewer, "module_notifications_edit") or _may_manage_account(viewer, account)):
            return permission_denied_response(["module_notifications_edit"])
        db_name = location_db(location, account)
        try:
            access_id = int(request.data.get("id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "id required"})
        rules = ProgeoAccess.objects.using(db_name).filter(pk=access_id, location=location)
        if not is_staff_admin(viewer):
            # Staff rules are hidden from customers - and not theirs to delete.
            rule = rules.first()
            if rule is not None and _staff_user_ids({rule.user_id}):
                return RequestFailed({"reason": "Access rule not found"})
        deleted, _ = rules.delete()
        if not deleted:
            return RequestFailed({"reason": "Access rule not found"})
        return RequestSuccess({"deleted": access_id})

    @staticmethod
    def _revoke_account_member(request, account):
        if not _may_manage_account(request.user, account):
            return permission_denied_response(["module_customer_admin_enabled"])
        try:
            user_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "user_id required"})
        if user_id == request.user.pk:
            return RequestFailed({"reason": "You cannot revoke your own access"})
        member = account.users.filter(pk=user_id, is_staff=False, is_superuser=False).first()
        if member is None:
            return RequestFailed({"reason": "User not found"})
        # A customer admin never takes another customer admin out (helper/account_members.py).
        refusal = account_members.account_change_refusal(request.user, member)
        if refusal:
            return RequestFailed({"reason": refusal})
        rules = account_members.remove_member(account, member, by=request.user)
        return RequestSuccess({"user_id": member.pk, "account": account.pk, "rules_deleted": rules})

    @require_module_permissions("module_notifications_enabled", "module_notifications_edit")
    @action(detail=True, url_path="access/user", methods=["POST"])
    def access_user_update(self, request, pk=None, *args, **kwargs):
        """Update contact data of an account user (quick fix missing email/mobile).

        POST {"user_id": N, "email": "...", "mobile": "..."} - only fields
        that are present and non-empty are changed. mobile is stored on the
        UserProfile (auth.User has no mobile column).
        """
        try:
            user_id = int(request.data.get("user_id"))
        except (TypeError, ValueError):
            return RequestFailed({"reason": "user_id required"})

        is_staff = is_staff_admin(request.user)
        account = None
        user = None
        for candidate_account in self._resolve_request_accounts(request):
            # Customers manage the users of accounts they belong to - not of
            # accounts where they only see single locations.
            if not is_staff and not is_account_member(request.user, candidate_account):
                continue
            found_user = candidate_account.users.filter(pk=user_id).first()
            if found_user:
                account = candidate_account
                user = found_user
                break

        # Single-access users of this location aren't account members.
        if not user:
            location, location_account = self._find_location(request, pk=pk)
            if (
                location
                and (is_staff or is_account_member(request.user, location_account))
                and ProgeoAccess.objects.using(location_db(location, location_account)).filter(
                    location=location, user_id=user_id
                ).exists()
            ):
                account = location_account
                user = User.objects.filter(pk=user_id).first()

        if not account or not user:
            return RequestFailed({"reason": "User not found in any of your accounts"})
        db_name = account_db(account)

        email = request.data.get("email")
        if email is not None and str(email).strip():
            email = str(email).strip()
            # Login links (and password resets) go to this address: changing
            # someone else's would take over their login.
            if not is_staff and user.pk != request.user.pk:
                return permission_denied_response(["staff"])
            if (user.is_staff or user.is_superuser) and not request.user.is_superuser and user.pk != request.user.pk:
                return permission_denied_response(["superuser"])
            try:
                validate_email(email)
            except ValidationError:
                return RequestFailed({"reason": "invalid email address"})
            user.email = email
            user.save(using=db_name)

        mobile = request.data.get("mobile")
        if mobile is not None and str(mobile).strip():
            from progeo.helper.phone_numbers import InvalidPhoneNumber, clean_phone

            stored = UserProfile.objects.using(db_name).filter(user_id=user_id).values_list("mobile", flat=True).first()
            try:
                mobile = clean_phone(mobile, stored)
            except InvalidPhoneNumber:
                return RequestFailed({"reason": "invalid phone number", "code": "phone_invalid"})
            profile, _ = UserProfile.objects.using(db_name).update_or_create(
                user_id=user_id,
                defaults={"mobile": mobile},
            )
        elif mobile is not None:
            profile = UserProfile.objects.using(db_name).filter(user_id=user_id).first()
            if profile is not None:
                profile.mobile = None
                if profile.is_empty():
                    profile.delete(using=db_name)
                else:
                    profile.save(using=db_name)

        profile = getattr(user, "profile", None)
        return RequestSuccess({
            "user": {
                "id": user.id,
                "username": user.username,
                "email": user.email,
                "mobile": profile.mobile if profile is not None else None,
            }
        })
