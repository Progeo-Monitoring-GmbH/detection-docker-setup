from collections import defaultdict
from itertools import chain

from django.conf import settings
from django.contrib.auth.models import Permission, User
from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.db import transaction
from rest_framework.permissions import IsAuthenticated
from rest_framework.views import APIView

from progeo.decorator import staff_permissions_denied
from progeo.helper import account_members
from progeo.helper.account_db import account_db
from progeo.helper.basics import RequestFailed, RequestSuccess
from progeo.helper.demo import DEMO_ACCOUNT_HASHES, DEMO_PERMISSION
from progeo.helper.location_access import is_staff_admin
from progeo.helper.password_rules import (
    WEAK_REASON,
    generate_password,
    is_minimally_strong,
)
from progeo.helper.tokens import revoke_user_tokens
from progeo.v1.models import (
    CUSTOMER_ADMIN_PERMISSION,
    DEFAULT_USER_PERMISSIONS,
    MODULE_PERMISSION_CODES,
    MODULE_PERMISSION_DEFINITIONS,
)

# Users / permissions always live on the default database.
_USER_DB = "default"

# Automatically granted to every newly created user, on top of whatever the
# creating admin explicitly selects.
_DEFAULT_USER_PERMISSION_CODES = {code for code, _ in DEFAULT_USER_PERMISSIONS}


def _is_customer_admin(user) -> bool:
    """A customer managing the users of their own account(s) - module
    permission CUSTOMER_ADMIN_PERMISSION, no staff flag. Staff are no customer admins:
    they manage everyone."""
    return bool(
        user and getattr(user, "is_active", False) and not is_staff_admin(user)
        and user.has_perm(f"progeo.{CUSTOMER_ADMIN_PERMISSION}")
    )


def _admin_accounts(user) -> list:
    """The accounts a customer admin manages: those they are a member of."""
    return list(user.accounts.order_by("name", "id"))


def _demo_user_ids() -> set:
    """The people of the public demo (manage.py demo_account): neither staff
    nor superuser, and members of the demo account(s) only - or holding the
    demo permission. Only demo_account changes them: /staff/ never lists them.
    Two queries."""
    from progeo.v1.models import Account

    people = User.objects.using(_USER_DB).filter(is_staff=False, is_superuser=False)
    other_accounts = Account.objects.using(_USER_DB).exclude(raw_hash__in=DEMO_ACCOUNT_HASHES)
    members = people.filter(accounts__raw_hash__in=DEMO_ACCOUNT_HASHES).exclude(accounts__in=other_accounts)
    holders = people.filter(
        user_permissions__codename=DEMO_PERMISSION, user_permissions__content_type__app_label="progeo",
    )
    return set(members.values_list("pk", flat=True)) | set(holders.values_list("pk", flat=True))


def _managed_users(admin):
    """The users `admin` may see and change on /staff/: staff everyone; a customer
    admin the customers (no staff, no superusers) of their accounts - not
    themselves. Never the demo's people (_demo_user_ids)."""
    users = User.objects.using(_USER_DB).exclude(pk__in=_demo_user_ids())
    if is_staff_admin(admin):
        return users.all()
    account_ids = [account.pk for account in _admin_accounts(admin)]
    return (
        users.filter(accounts__in=account_ids, is_staff=False, is_superuser=False)
        .exclude(pk=admin.pk)
        .distinct()
    )


def _refuse_unheld(request, *codes):
    """The 403 when the requester lacks one of the button permissions
    `codes` (module_user_*, held by staff too - decorator.holds_permission)."""
    from progeo.decorator import missing_held_permissions, permission_denied_response

    missing = missing_held_permissions(request.user, *codes)
    return permission_denied_response(missing) if missing else None


def _accounts_with_locations(accounts) -> set:
    """The pks of `accounts` that hold a location (in their database; one it
    doesn't configure: unknown - counted in). One query per database, not
    per account - the users table lists them all."""
    from django.db import connections

    from progeo.v1.models import ProgeoLocation

    found, by_db = set(), defaultdict(list)
    for account in accounts:
        if account_db(account) in connections.databases:
            by_db[account_db(account)].append(account.pk)
        else:
            found.add(account.pk)
    for db_name, pks in by_db.items():
        found.update(
            ProgeoLocation.objects.using(db_name).filter(account_id__in=pks)
            .values_list("account_id", flat=True).distinct()
        )
    return found


def _require_user_admin(request):
    """None for staff and customer admins (the users table), else the refusal."""
    if is_staff_admin(request.user):
        return staff_permissions_denied(request.user, "module_admin_staff_enabled")
    if _is_customer_admin(request.user):
        return None
    return RequestFailed({"reason": "Staff access required"}, status=403)


def _permission_objects(codes):
    """Resolve module permission rows (created on demand, like the admin form)."""
    from django.contrib.contenttypes.models import ContentType

    from progeo.v1.models import UserModulePermissions

    content_type = ContentType.objects.db_manager(_USER_DB).get_for_model(
        UserModulePermissions,
        for_concrete_model=False,
    )
    labels_by_code = dict(UserModulePermissions._meta.permissions)
    ids = []
    for code in codes:
        perm, _ = Permission.objects.using(_USER_DB).get_or_create(
            content_type=content_type,
            codename=code,
            defaults={"name": labels_by_code.get(code, code.replace("_", " ").title())},
        )
        ids.append(perm.pk)
    return Permission.objects.using(_USER_DB).filter(pk__in=ids)


def _grantable_codes(user):
    """Permission codes the given user may grant to others: their own - all
    for superusers. The customer admin permission only staff grant (also without
    holding it); a customer admin never passes it on."""
    if getattr(user, "is_superuser", False):
        return set(MODULE_PERMISSION_CODES)
    own = {code for code in MODULE_PERMISSION_CODES if user.has_perm(f"progeo.{code}")}
    if is_staff_admin(user):
        return own | {CUSTOMER_ADMIN_PERMISSION}
    return own - {CUSTOMER_ADMIN_PERMISSION}


def _module_codes_by_user():
    """{user id: module codes granted directly or via a group} of every user, in
    two queries - user.has_perm() loads each user's permissions separately."""
    module_perms = Permission.objects.using(_USER_DB).filter(
        content_type__app_label="progeo", codename__in=MODULE_PERMISSION_CODES
    )
    direct = User.user_permissions.through.objects.using(_USER_DB).filter(
        permission__in=module_perms
    ).values_list("user_id", "permission__codename")
    via_groups = User.groups.through.objects.using(_USER_DB).filter(
        group__permissions__in=module_perms
    ).values_list("user_id", "group__permissions__codename")

    codes_by_user = defaultdict(set)
    for user_id, code in chain(direct, via_groups):
        codes_by_user[user_id].add(code)
    return codes_by_user


def _two_factor_user_ids():
    """Ids of all users with a confirmed second factor (one query, for lists)."""
    from progeo.v1.models import TwoFactorDevice

    return set(
        TwoFactorDevice.objects.using(_USER_DB).filter(confirmed_at__isnull=False).values_list("user_id", flat=True)
    )


def _accounts_by_user(user_ids=None):
    """{user id: [{"id", "name"}, ...]} of the accounts the users are members
    of (Account.users - they see every location of those accounts), sorted
    by name. One query; `user_ids` limits it. Single-location access
    (ProgeoAccess, in the project databases) is not part of it."""
    from progeo.v1.models import Account

    # The demo account is not shown on /staff/ (demo_account manages it).
    memberships = Account.users.through.objects.using(_USER_DB).exclude(account__raw_hash__in=DEMO_ACCOUNT_HASHES)
    if user_ids is not None:
        memberships = memberships.filter(user_id__in=user_ids)
    accounts = {}
    for user_id, account_id, name in memberships.values_list("user_id", "account_id", "account__name"):
        accounts.setdefault(user_id, []).append({"id": account_id, "name": name})
    for entries in accounts.values():
        entries.sort(key=lambda entry: ((entry["name"] or "").lower(), entry["id"]))
    return accounts


def _single_access_counts(user_ids=None):
    """{user id: objects reached by single access (ProgeoAccess) outside the
    user's own accounts} - their accounts already give them those objects (a
    rule there only holds notification settings). Without any account every
    such object counts. Two queries, from the access index in "default"
    (ProgeoAccessIndex - kept by the ProgeoAccess signals), not the project
    databases."""
    from progeo.v1.models import Account, ProgeoAccessIndex

    rows = ProgeoAccessIndex.objects.using(_USER_DB)
    memberships = Account.users.through.objects.using(_USER_DB)
    if user_ids is not None:
        rows, memberships = rows.filter(user_id__in=user_ids), memberships.filter(user_id__in=user_ids)
    own = defaultdict(set)
    for user_id, account_id in memberships.values_list("user_id", "account_id"):
        own[user_id].add(account_id)
    counts = defaultdict(int)
    for user_id, account_id in rows.values_list("user_id", "location__account_id"):
        if account_id is None or account_id not in own[user_id]:
            counts[user_id] += 1
    return counts


def _shown_accounts(admin, user_ids=None):
    """_accounts_by_user() as `admin` may see it: a customer admin only their
    own accounts - not which other customers' accounts their users are in."""
    accounts = _accounts_by_user(user_ids)
    if is_staff_admin(admin):
        return accounts
    own = {account.pk for account in _admin_accounts(admin)}
    return {user_id: [entry for entry in entries if entry["id"] in own] for user_id, entries in accounts.items()}


def _session_activity_by_user(user_ids=None):
    """{user id: newest creation time} of the refresh tokens still valid (not
    expired, not blacklisted) - the users logged in somewhere. Every login and
    every renewal (about hourly while a tab is open; tokens rotate) issues a
    new one, so the time is also the user's last sign of activity. One query;
    `user_ids` limits it."""
    from django.db.models import Max
    from django.utils import timezone
    from rest_framework_simplejwt.token_blacklist.models import OutstandingToken

    tokens = OutstandingToken.objects.using(_USER_DB).filter(
        user_id__isnull=False, expires_at__gt=timezone.now(), blacklistedtoken__isnull=True,
    )
    if user_ids is not None:
        tokens = tokens.filter(user_id__in=user_ids)
    return {row["user_id"]: row["last"] for row in tokens.values("user_id").annotate(last=Max("created_at"))}


def _user_payload(user, grantable, granted_codes=None, two_factor_ids=None, sessions=None, accounts=None,
                  single_access=None):
    """`granted_codes`: the user's entry of _module_codes_by_user() for lists;
    None asks user.has_perm() (single users). `two_factor_ids`: see
    _two_factor_user_ids() (lists); None looks the user up. `sessions`: see
    _session_activity_by_user() (lists); None looks the user up. `accounts`:
    see _accounts_by_user() (lists); None looks the user up. `single_access`:
    see _single_access_counts() (lists); None looks the user up."""
    from progeo.helper.two_factor import is_enabled
    if sessions is None:
        sessions = _session_activity_by_user([user.pk])
    if accounts is None:
        accounts = _accounts_by_user([user.pk])
    if single_access is None:
        single_access = _single_access_counts([user.pk])
    values = {}
    for code in MODULE_PERMISSION_CODES:
        if granted_codes is None:
            values[code] = user.has_perm(f"progeo.{code}")
        else:
            # Same rules as ModelBackend: inactive users have no permissions, active superusers all.
            values[code] = user.is_active and (user.is_superuser or code in granted_codes)
    return {
        "id": user.pk,
        "username": user.username,
        "email": user.email,
        "is_staff": user.is_staff,
        "is_superuser": user.is_superuser,
        "is_active": user.is_active,
        "date_joined": user.date_joined.isoformat() if user.date_joined else None,
        "last_login": user.last_login.isoformat() if user.last_login else None,
        "two_factor_enabled": user.pk in two_factor_ids if two_factor_ids is not None else is_enabled(user),
        "logged_in": user.pk in sessions,
        "last_activity": sessions[user.pk].isoformat() if sessions.get(user.pk) else None,
        "permissions": values,
        "grantable": {code: values[code] for code in grantable},
        # The accounts the user belongs to (/staff/: coloured boxes, "full access").
        "accounts": accounts.get(user.pk, []),
        # Objects reached by single access beyond those accounts (/staff/: the number beside them).
        "single_access": single_access.get(user.pk, 0),
    }


def _apply_permissions(user, requested_codes, grantable, keep_ungrantable=False):
    """Replace the user's module permissions, only granting codes the admin
    has. `keep_ungrantable` (customer admins): the codes the admin can't grant
    stay as they are - neither removed nor added."""
    requested = set(requested_codes or [])
    allowed = requested & grantable
    denied = requested - grantable
    if keep_ungrantable:
        # What the user holds already is no attempt to grant it.
        held = {code for code in MODULE_PERMISSION_CODES if user.has_perm(f"progeo.{code}")}
        denied -= held

    all_perms = _permission_objects(grantable if keep_ungrantable else MODULE_PERMISSION_CODES)
    Through = User.user_permissions.through
    # Clear the module permissions (those the admin can grant, for a customer
    # admin), then re-grant the allowed ones.
    Through.objects.using(_USER_DB).filter(
        user_id=user.pk,
        permission_id__in=all_perms.values_list("pk", flat=True),
    ).delete()
    if allowed:
        allowed_perms = _permission_objects(allowed)
        Through.objects.using(_USER_DB).bulk_create(
            [Through(user_id=user.pk, permission_id=perm.pk) for perm in allowed_perms],
            ignore_conflicts=True,
        )
    # Bulk writes send no m2m signals: the user's open pages learn it here.
    from progeo.helper.permission_version import bump

    bump([user.pk])
    return sorted(denied)


def _generate_password(length=16):
    """Random password that passes the strength rules (helper/password_rules.py)."""
    return generate_password(length)


class StaffUserListView(APIView):
    """List / create users. Staff: every user; customer admins: the customers of
    their own accounts (_managed_users)."""

    permission_classes = [IsAuthenticated]

    def get(self, request, *args, **kwargs):
        denied = _require_user_admin(request)
        if denied:
            return denied

        grantable = _grantable_codes(request.user)
        users = list(_managed_users(request.user).order_by("username"))
        codes_by_user = _module_codes_by_user()
        two_factor_ids = _two_factor_user_ids()
        sessions = _session_activity_by_user()
        # A customer admin sees their own accounts only - not which other
        # customers' accounts their users belong to as well.
        accounts = _shown_accounts(request.user)
        # Counted against all of a user's accounts - also those a customer admin doesn't see.
        single_access = _single_access_counts([user.pk for user in users])
        customer = not is_staff_admin(request.user)
        admin_accounts = (
            [{"id": account.pk, "name": account.name} for account in _admin_accounts(request.user)] if customer else []
        )
        account_choices = list(account_members.account_scope(request.user))
        with_locations = _accounts_with_locations(account_choices)
        return RequestSuccess({
            # "staff": every user; "customer": the users of admin_accounts.
            "scope": "customer" if customer else "staff",
            "admin_accounts": admin_accounts,
            # The accounts the admin may hand out / take away (account_members.account_scope);
            # has_locations: a customer admin's new user gets the ones without locations ticked.
            "account_choices": [
                {"id": account.pk, "name": account.name, "has_locations": account.pk in with_locations}
                for account in account_choices
            ],
            "users": [
                _user_payload(user, grantable, codes_by_user.get(user.pk, set()), two_factor_ids, sessions, accounts,
                              single_access)
                for user in users
            ],
            "grantable_codes": sorted(grantable),
            "all_permission_defs": [
                {"code": code, "label": label}
                for code, label in MODULE_PERMISSION_DEFINITIONS
            ],
        })

    def post(self, request, *args, **kwargs):
        denied = _require_user_admin(request)
        if denied:
            return denied

        data = request.data if isinstance(request.data, dict) else {}
        # Creating needs module_user_add; the invitation sent along
        # module_user_invitable, a user created deactivated module_user_disability.
        codes = ["module_user_add"]
        if data.get("send_invite"):
            codes.append("module_user_invitable")
        if "is_active" in data and not data.get("is_active"):
            codes.append("module_user_disability")
        if (denied := _refuse_unheld(request, *codes)) is not None:
            return denied
        username = (data.get("username") or "").strip()
        email = (data.get("email") or "").strip()

        # The new user's accounts: "accounts" (ids, account_members.account_scope),
        # or a customer admin's single "account_id". A customer admin creates
        # customers of at least one of their accounts - else they couldn't see them.
        customer = not is_staff_admin(request.user)
        if customer and (data.get("is_staff") or data.get("is_superuser")):
            return RequestFailed({"reason": "Only staff may create staff users"}, status=403)
        scope = {account.pk: account for account in account_members.account_scope(request.user)}
        if "accounts" in data:
            try:
                new_accounts = {int(account_id) for account_id in (data.get("accounts") or [])}
            except (TypeError, ValueError):
                return RequestFailed({"reason": "accounts must be a list of account ids"})
            if new_accounts - set(scope):
                return RequestFailed({"reason": "You can only add users to your own accounts" if customer else "Unknown account"},
                                     status=403 if customer else 400)
            if customer and not new_accounts:
                return RequestFailed({"reason": "Choose at least one of your accounts"})
        elif customer:
            account_id = data.get("account_id")
            if account_id in (None, ""):
                if len(scope) != 1:
                    return RequestFailed({"reason": "account_id required: the account the user belongs to"})
                new_accounts = set(scope)
            else:
                new_accounts = {pk for pk in scope if str(pk) == str(account_id)}
                if not new_accounts:
                    return RequestFailed({"reason": "You can only add users to your own accounts"}, status=403)
        else:
            new_accounts = set()

        # The login name is the email address (made unique, like every other way
        # users come in - access_requests._username_for); the portal sends no
        # username any more, API callers still may.
        if not email and not username:
            return RequestFailed({"reason": "email is required"})
        if email:
            try:
                validate_email(email)
            except ValidationError:
                return RequestFailed({"reason": "invalid email address"})
            if User.objects.using(_USER_DB).filter(email__iexact=email).exists():
                return RequestFailed({"reason": "A user with this email address already exists"})
        if not username:
            from progeo.helper.access_requests import _username_for

            username = _username_for(email)
        elif User.objects.using(_USER_DB).filter(username=username).exists():
            return RequestFailed({"reason": f"Username '{username}' already exists"})

        # A password typed in has to be a good one (helper/password_rules.py,
        # as in the profile); none - one is generated and shown once.
        password = data.get("password") or ""
        generated = not password
        if generated:
            password = _generate_password()
        else:
            from progeo.helper.access_requests import password_errors

            # The reason is the text the page shows (Snackbar errorReason).
            if not is_minimally_strong(password):
                return RequestFailed({"reason": WEAK_REASON, "code": "weak_password"})
            errors = password_errors(password, User(username=username, email=email),
                                     getattr(request, "LANGUAGE_CODE", None))
            if errors:
                return RequestFailed({"reason": " ".join(errors), "code": "password", "errors": errors})

        grantable = _grantable_codes(request.user)
        is_staff = bool(data.get("is_staff", False)) and is_staff_admin(request.user)
        # Only superusers may create other superusers.
        is_superuser = bool(data.get("is_superuser", False)) and request.user.is_superuser

        with transaction.atomic(using=_USER_DB):
            user = User.objects.db_manager(_USER_DB).create_user(
                username=username,
                email=email,
                password=password,
                is_staff=is_staff,
                is_superuser=is_superuser,
                is_active=bool(data.get("is_active", True)),
            )
            # The new user starts in the language of whoever creates them.
            from progeo.helper.user_provisioning import (
                creator_language,
                start_in_language,
            )

            start_in_language(user, creator_language(request.user, request))
            requested_codes = set(data.get("permissions", []))
            denied_codes = _apply_permissions(user, requested_codes | _DEFAULT_USER_PERMISSION_CODES, grantable)
            # Only what the admin selected counts as denied - defaults they may
            # not grant themselves are left out silently.
            denied_codes = [code for code in denied_codes if code in requested_codes]
            for account_id in sorted(new_accounts):
                scope[account_id].users.add(user)

        invite_sent = bool(data.get("send_invite")) and _queue_invite(user) is None
        return RequestSuccess({
            "user": _user_payload(user, grantable, accounts=_shown_accounts(request.user, [user.pk])),
            "generated_password": password if generated else None,
            "denied_permissions": denied_codes,
            "invite_sent": invite_sent,
        })


def _queue_invite(user):
    """Mail `user` a one-time login link (helper/login_links.py) in the
    background; returns why not (no mail, inactive, staff) or None."""
    from progeo.helper import outbound
    from progeo.helper.login_links import eligible
    from progeo.tasks import send_login_link_task

    reason = eligible(user)
    if reason is None:
        outbound.dispatch(send_login_link_task, user.pk, "invite")
    return reason


class StaffUserInviteView(APIView):
    """Send a user the invite mail with a one-time login link (72h)."""

    permission_classes = [IsAuthenticated]

    _REASONS = {
        "inactive": "Der Benutzer ist deaktiviert.",
        "no_email": "Der Benutzer hat keine E-Mail-Adresse.",
        "staff": "Mitarbeiter und Administratoren erhalten keine Anmeldelinks.",
    }

    def post(self, request, pk=None, *args, **kwargs):
        denied = _require_user_admin(request) or _refuse_unheld(request, "module_user_invitable")
        if denied:
            return denied
        user = _managed_users(request.user).filter(pk=pk).first()
        if not user:
            return RequestFailed({"reason": "Unknown user"})
        reason = _queue_invite(user)
        if reason:
            return RequestFailed({"reason": self._REASONS.get(reason, reason)})
        return RequestSuccess({"user_id": user.pk})


class StaffUserDetailView(APIView):
    """Update a single user - staff any, customer admins the customers of their
    accounts (no staff flags, no second factor)."""

    permission_classes = [IsAuthenticated]

    def _resolve_target(self, request, pk):
        denied = _require_user_admin(request)
        if denied:
            return denied, None
        # A customer admin's: only the customers of their accounts.
        user = _managed_users(request.user).filter(pk=pk).first()
        if not user:
            return RequestFailed({"reason": "Unknown user"}), None
        return None, user

    def post(self, request, pk=None, *args, **kwargs):
        denied, user = self._resolve_target(request, pk)
        if denied:
            return denied

        data = request.data if isinstance(request.data, dict) else {}
        grantable = _grantable_codes(request.user)
        denied_codes = []
        update_fields = []
        customer = not is_staff_admin(request.user)
        if customer:
            # Staff flags and the second factor stay staff business; the
            # form sends is_staff: false along - that is no change.
            if data.get("is_staff") or data.get("is_superuser") or data.get("reset_two_factor"):
                return RequestFailed({"reason": "Staff access required"}, status=403)
            data = {key: value for key, value in data.items() if key not in ("is_staff", "is_superuser")}

        # Email (optional, like on create - empty clears it)
        if "email" in data:
            email = (data.get("email") or "").strip()
            if email:
                try:
                    validate_email(email)
                except ValidationError:
                    return RequestFailed({"reason": "invalid email address"})
            user.email = email
            update_fields.append("email")

        # Staff flag: only superusers may demote other staff members they cannot
        # replace (a staff member may promote, but never touch superusers).
        if "is_staff" in data:
            if user.is_superuser and not request.user.is_superuser:
                return RequestFailed({"reason": "Only superusers may modify superusers"}, status=403)
            user.is_staff = bool(data.get("is_staff", False))
            update_fields.append("is_staff")

        # Superuser flag: only superusers.
        if "is_superuser" in data and request.user.is_superuser:
            if user.pk == request.user.pk and not data.get("is_superuser"):
                return RequestFailed({"reason": "You cannot remove your own superuser status"})
            user.is_superuser = bool(data.get("is_superuser", False))
            update_fields.append("is_superuser")

        # Active flag (deactivate, not delete) - a change needs module_user_disability
        # (the form sends the unchanged flag along).
        if "is_active" in data:
            if bool(data.get("is_active", True)) != user.is_active and (
                denied := _refuse_unheld(request, "module_user_disability")
            ) is not None:
                return denied
            if user.pk == request.user.pk and not data.get("is_active"):
                return RequestFailed({"reason": "You cannot deactivate yourself"})
            user.is_active = bool(data.get("is_active", True))
            update_fields.append("is_active")

        # Lost authenticator: remove the second factor (the user sets it up
        # again) and end the user's logins. A superuser's only by superusers.
        if data.get("reset_two_factor") and user.is_superuser and not request.user.is_superuser:
            return RequestFailed({"reason": "Only superusers may modify superusers"}, status=403)

        # Accounts: the wanted ones within the admin's scope - the form sends
        # them along unchanged, that is no change (account_members.set_accounts:
        # a customer admin never changes their own or another customer admin's).
        account_change = {"added": [], "removed": [], "rules_deleted": 0}
        if "accounts" in data:
            try:
                account_change = account_members.set_accounts(request.user, user, data.get("accounts") or [])
            except ValueError as refusal:
                return RequestFailed({"reason": str(refusal)})

        # Permissions (only codes the admin has on their own account).
        if "permissions" in data:
            denied_codes = _apply_permissions(user, data.get("permissions", []), grantable, keep_ungrantable=customer)

        if update_fields:
            user.save(using=_USER_DB, update_fields=update_fields)

        if data.get("reset_two_factor"):
            from progeo.helper.two_factor import disable

            if disable(user):
                revoke_user_tokens(user)

        return RequestSuccess({
            "user": _user_payload(user, grantable, accounts=_shown_accounts(request.user, [user.pk])),
            "denied_permissions": denied_codes,
            "accounts_added": account_change["added"],
            "accounts_removed": account_change["removed"],
        })

    def put(self, request, pk=None, *args, **kwargs):
        return self.post(request, *args, pk=pk, **kwargs)

    def patch(self, request, pk=None, *args, **kwargs):
        return self.post(request, *args, pk=pk, **kwargs)


def _code_list(value):
    """A list of permission codes from the request, else None."""
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(code, str) for code in value):
        return None
    return value


def _change_of(entry):
    """One change of the request ({user_ids, grant, revoke}) as (user ids,
    grant, revoke) and None - else None and why it is refused."""
    if not isinstance(entry, dict):
        return None, "Invalid change"
    raw_ids = entry.get("user_ids")
    if not isinstance(raw_ids, list) or not raw_ids:
        return None, "No users selected"
    try:
        user_ids = {int(pk) for pk in raw_ids}
    except (TypeError, ValueError):
        return None, "Invalid user ids"
    grant, revoke = _code_list(entry.get("grant")), _code_list(entry.get("revoke"))
    if grant is None or revoke is None:
        return None, "grant and revoke must be lists of permission codes"
    grant, revoke = set(grant), set(revoke)
    if unknown := (grant | revoke) - set(MODULE_PERMISSION_CODES):
        return None, f"Unknown permissions: {', '.join(sorted(unknown))}"
    if both := grant & revoke:
        return None, f"Granted and revoked at once: {', '.join(sorted(both))}"
    if not grant and not revoke:
        return None, "No permission changes"
    return (user_ids, grant, revoke), None


def _changes_of(data):
    """The changes of the request - its list `changes`, else the request
    itself as the one change - and None; else None and why it is refused
    (one bad change refuses them all)."""
    if "changes" not in data:
        change, reason = _change_of(data)
        return ([change] if change else None), reason
    raw = data.get("changes")
    if not isinstance(raw, list) or not raw:
        return None, "No changes"
    changes = []
    for entry in raw:
        change, reason = _change_of(entry)
        if reason:
            return None, reason
        changes.append(change)
    return changes, None


class StaffUserBulkPermissionsView(APIView):
    """Grant and take away module permissions of several users at once
    (/staff/: the ticked rows, "Rechte vergeben"). Whoever may edit a single
    user's permissions (StaffUserDetailView, _require_user_admin): staff with
    module_admin_staff_enabled, customer admins for their customers.

    POST {"user_ids": [...], "grant": [codes], "revoke": [codes]} - or
    several such changes at once, {"changes": [{user_ids, grant, revoke},
    ...]}, saved together (one transaction: all or none). Only codes the
    requester may grant (_grantable_codes) change - the others come back in
    denied_permissions; the users' other permissions stay as they are.
    Only users the requester manages (_managed_users) count; superusers hold
    every permission anyway and only superusers change them. A permission a
    user holds through a group stays - only direct ones are taken away.
    {updated: [usernames], skipped: [{username, reason}], denied_permissions}."""

    permission_classes = [IsAuthenticated]

    def post(self, request, *args, **kwargs):
        denied = _require_user_admin(request)
        if denied:
            return denied

        data = request.data if isinstance(request.data, dict) else {}
        changes, reason = _changes_of(data)
        if reason:
            return RequestFailed({"reason": reason})

        grantable = _grantable_codes(request.user)
        requested = set().union(*(grant | revoke for _, grant, revoke in changes))
        denied_codes = sorted(requested - grantable)

        all_ids = set().union(*(user_ids for user_ids, _, _ in changes))
        users = list(_managed_users(request.user).filter(pk__in=all_ids).order_by("username"))
        if not users:
            return RequestFailed({"reason": "Unknown users"})
        protected = not request.user.is_superuser
        skipped = [{"username": user.username, "reason": "superuser"} for user in users
                   if user.is_superuser and protected]
        targets = {user.pk for user in users if not (user.is_superuser and protected)}

        updated = self._apply(changes, targets, grantable)
        if updated:
            # Bulk writes send no m2m signals: the users' open pages learn it here.
            from progeo.helper.permission_version import bump

            bump(sorted(updated))

        return RequestSuccess({
            "updated": [user.username for user in users if user.pk in updated],
            "skipped": skipped,
            "denied_permissions": denied_codes,
        })

    @staticmethod
    def _apply(changes, targets, grantable):
        """Writes every change (only to `targets`, only `grantable` codes) in
        one transaction - the ids of the users changed."""
        codes = sorted(set().union(*(grant | revoke for _, grant, revoke in changes)) & grantable)
        permission_ids = dict(_permission_objects(codes).values_list("codename", "pk")) if codes else {}
        Through = User.user_permissions.through
        updated = set()
        with transaction.atomic(using=_USER_DB):
            for user_ids, grant, revoke in changes:
                grant, revoke = grant & grantable, revoke & grantable
                ids = sorted(user_ids & targets)
                if not ids or not (grant or revoke):
                    continue
                if revoke:
                    Through.objects.using(_USER_DB).filter(
                        user_id__in=ids,
                        permission_id__in=[permission_ids[code] for code in revoke],
                    ).delete()
                if grant:
                    Through.objects.using(_USER_DB).bulk_create(
                        [Through(user_id=pk, permission_id=permission_ids[code]) for pk in ids for code in grant],
                        ignore_conflicts=True,
                    )
                updated.update(ids)
        return updated


class StaffUserPasswordView(APIView):
    """Generate a new random password for a user (returned exactly once)."""

    permission_classes = [IsAuthenticated]

    def post(self, request, pk=None, *args, **kwargs):
        denied = staff_permissions_denied(request.user, "module_admin_staff_enabled")
        if denied is not None:
            return denied

        user = User.objects.using(_USER_DB).filter(pk=pk).first()
        if not user:
            return RequestFailed({"reason": "Unknown user"})
        if user.is_superuser and not request.user.is_superuser:
            return RequestFailed({"reason": "Only superusers may reset superuser passwords"}, status=403)

        new_password = _generate_password()
        user.set_password(new_password)
        user.save(using=_USER_DB, update_fields=["password"])
        revoke_user_tokens(user)
        return RequestSuccess({"user_id": user.pk, "username": user.username, "new_password": new_password})


class StaffUserDeleteView(APIView):
    """Delete a user. Staff members only; cannot delete yourself or other superusers."""

    permission_classes = [IsAuthenticated]

    def post(self, request, pk=None, *args, **kwargs):
        denied = staff_permissions_denied(request.user, "module_admin_staff_enabled")
        if denied is not None:
            return denied
        if (denied := _refuse_unheld(request, "module_user_erasability")) is not None:
            return denied

        user = User.objects.using(_USER_DB).filter(pk=pk).first()
        if not user:
            return RequestFailed({"reason": "Unknown user"})
        if user.pk == request.user.pk:
            return RequestFailed({"reason": "You cannot delete your own account"})
        if user.is_superuser and not request.user.is_superuser:
            return RequestFailed({"reason": "Only superusers may delete superusers"}, status=403)

        username = user.username
        user.delete(using=_USER_DB)
        return RequestSuccess({"deleted": username})


class StaffUserImpersonateView(APIView):
    """Log in as another user: a superuser gets an access token of another user - no
    password, no 2FA - to see the portal as that user. Superusers only, never
    for another superuser or an inactive user. The token carries the signed
    `impersonator_id`; ImpersonationMiddleware enforces its limits. No refresh
    token: the access token's lifetime (SIMPLE_JWT ACCESS_TOKEN_LIFETIME) is
    the longest it can last, and the target's last_login stays untouched."""

    permission_classes = [IsAuthenticated]

    def post(self, request, pk=None, *args, **kwargs):
        from progeo.helper.basics import ilog
        from progeo.v1.serializers import ProgeoTokenObtainPairSerializer

        if not request.user.is_superuser:
            return RequestFailed({"reason": "Superuser access required"}, status=403)
        user = User.objects.using(_USER_DB).filter(pk=pk).first()
        if not user:
            return RequestFailed({"reason": "Unknown user"})
        if user.pk == request.user.pk:
            return RequestFailed({"reason": "You cannot log in as yourself"})
        if user.is_superuser:
            return RequestFailed({"reason": "Superusers cannot be impersonated"}, status=403)
        if not user.is_active:
            return RequestFailed({"reason": "The user is deactivated"})

        access = ProgeoTokenObtainPairSerializer.get_token(user).access_token
        access["impersonator_id"] = request.user.pk
        access["impersonator"] = request.user.username
        ilog(f"{request.user.username} logs in as {user.username} (id {user.pk})", tag="[IMPERSONATION]")
        return RequestSuccess({"access": str(access), "username": user.username})


def _qr_code_title(user) -> str:
    """The heading of a user's QR code card: the full name, else the login name."""
    from progeo.authentication import login_name

    return user.get_full_name().strip() or login_name(user)


class StaffUserQrCodesView(APIView):
    """The login QR codes of several users as one printable HTML sheet (A4,
    half a page per user, a cut line between them) - the same code each user
    sees in Mein Konto (UserProfileViewSet.qr_code): {"token": "..."}.

    POST {"user_ids": [...]}. Superusers only. A user's valid DRF token is
    kept; one is created only if there is none (or it expired). Either way it
    is valid until revoked from now on (helper/tokens.mark_qr_token). Inactive users
    and other superusers get no code (a printed superuser login is too much).
    {html, filename, created: [usernames], skipped: [{username, reason}]}."""

    permission_classes = [IsAuthenticated]

    def post(self, request, *args, **kwargs):
        import json

        from django.template.loader import render_to_string
        from django.utils import timezone

        from progeo.authentication import login_name
        from progeo.helper.basics import ilog
        from progeo.helper.tokens import drf_token_for_qr_code
        from progeo.v1.viewsets.setup_viewset import qr_code_data_uri

        if not request.user.is_superuser:
            return RequestFailed({"reason": "Superuser access required"}, status=403)
        raw_ids = request.data.get("user_ids")
        if not isinstance(raw_ids, list) or not raw_ids:
            return RequestFailed({"reason": "No users selected"})
        try:
            user_ids = [int(pk) for pk in raw_ids]
        except (TypeError, ValueError):
            return RequestFailed({"reason": "Invalid user ids"})

        users = list(User.objects.using(_USER_DB).filter(pk__in=user_ids).order_by("last_name", "first_name", "email", "username"))
        if not users:
            return RequestFailed({"reason": "Unknown users"})

        cards, created, skipped = [], [], []
        for user in users:
            if not user.is_active:
                skipped.append({"username": user.username, "reason": "inactive"})
                continue
            if user.is_superuser and user.pk != request.user.pk:
                skipped.append({"username": user.username, "reason": "superuser"})
                continue
            token, was_created = drf_token_for_qr_code(user)
            if was_created:
                created.append(user.username)
            cards.append({
                "title": _qr_code_title(user),
                "login": login_name(user),
                "image": qr_code_data_uri(json.dumps({"token": token.key})),
            })

        if not cards:
            return RequestFailed({"reason": "No QR code possible for the selected users", "skipped": skipped})

        # localtime() refuses the naive now() of the servers (USE_TZ = False),
        # where now() already is local time.
        now = timezone.localtime() if settings.USE_TZ else timezone.now()
        html = render_to_string("qrcode/users.html", {"cards": cards, "generated_at": now})
        ilog(f"{request.user.username} exported login QR codes of {len(cards)} users "
             f"({len(created)} tokens created)", tag="[QR-CODES]")
        return RequestSuccess({
            "html": html,
            "filename": f"qr-codes-{now:%Y-%m-%d-%H%M}.html",
            "created": created,
            "skipped": skipped,
        })
