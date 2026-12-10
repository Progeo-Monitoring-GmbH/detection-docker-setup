"""Benutzerverwaltung: /api/auth-support/staff/users/... (staff only).

Staff may list, create, update, reset and delete users, but can only grant
module permissions they hold themselves and never touch superusers; a
superuser can't lock themselves out.
"""
import pytest
from django.contrib.auth.models import User

from progeo.tests import factories as f

BASE = "/api/auth-support/staff/users/"


def _user(pk):
    return User.objects.using(f.DB).get(pk=pk)


def _codes(user):
    return set(
        _user(user.pk).user_permissions.filter(content_type__app_label="progeo").values_list("codename", flat=True)
    )


@pytest.fixture
def staff(api_client):
    user = f.make_user(
        staff=True,
        perms=(
            "module_admin_staff_enabled",
            "module_locations_enabled",
            "module_devices_enabled",
        ),
    )
    api_client.force_authenticate(user=user)
    return user


@pytest.fixture
def superuser(api_client):
    user = f.make_user(staff=True, is_superuser=True)
    api_client.force_authenticate(user=user)
    return user


# -- staff only --------------------------------------------------------------

# The users table answers non-staff with 400 (_require_user_admin - customer
# admins pass there), password and delete with the 403 of staff_permissions_denied.
@pytest.mark.parametrize(
    "method, url, status",
    [
        ("get", BASE, 403),
        ("post", BASE, 403),
        ("post", BASE + "{pk}/update/", 403),
        ("post", BASE + "{pk}/password/", 403),
        ("post", BASE + "{pk}/delete/", 403),
    ],
)
def test_non_staff_is_refused_everywhere(api_client, method, url, status):
    target = f.make_user()
    regular = f.make_user(perms=("module_admin_enabled",))
    api_client.force_authenticate(user=regular)

    response = getattr(api_client, method)(url.format(pk=target.pk), {"username": "x", "email": "a@b.de"}, format="json")

    assert response.status_code == status
    assert response.json() == {"reason": "Staff access required", "success": False}
    assert User.objects.using(f.DB).filter(pk=target.pk).exists()
    assert not User.objects.using(f.DB).filter(username="x").exists()


def test_anonymous_is_rejected(api_client):
    assert api_client.get(BASE).status_code in (401, 403)


@pytest.mark.parametrize(
    "method, url",
    [
        ("get", BASE),
        ("post", BASE + "{pk}/password/"),
        ("post", BASE + "{pk}/delete/"),
    ],
)
def test_staff_without_user_admin_permission_is_refused(api_client, method, url):
    target = f.make_user()
    api_client.force_authenticate(user=f.make_user(staff=True))

    response = getattr(api_client, method)(
        url.format(pk=target.pk),
        {"username": "x", "email": "a@b.de"},
        format="json",
    )

    assert response.status_code == 403
    assert response.json()["missing_permissions"] == ["module_admin_staff_enabled"]
    assert User.objects.using(f.DB).filter(pk=target.pk).exists()


# -- list --------------------------------------------------------------------

def test_list_contains_users_with_permissions_and_grantable_subset(api_client, staff):
    other = f.make_user(perms=("module_locations_enabled", "module_backup_enabled"))

    body = api_client.get(BASE).json()

    assert body["success"] is True
    # Their own codes (with the button permissions every staff member got,
    # helper/button_permissions.py) - and the customer admin permission, which only staff grant.
    assert body["grantable_codes"] == [
        "module_admin_staff_enabled", "module_customer_admin_enabled",
        "module_devices_enabled", "module_locations_enabled", "module_locations_mergable",
        "module_locations_selectable", "module_user_add", "module_user_disability",
        "module_user_erasability", "module_user_invitable", "module_user_revokable",
    ]
    row = next(user for user in body["users"] if user["id"] == other.pk)
    assert row["permissions"]["module_backup_enabled"] is True
    assert row["permissions"]["module_docker_enabled"] is False
    assert row["grantable"] == {
        "module_admin_staff_enabled": False, "module_devices_enabled": False,
        "module_locations_enabled": True, "module_customer_admin_enabled": False,
        "module_locations_mergable": False, "module_locations_selectable": False, "module_user_add": False, "module_user_disability": False,
        "module_user_erasability": False, "module_user_invitable": False, "module_user_revokable": False,
    }
    assert {d["code"] for d in body["all_permission_defs"]} >= {"module_backup_enabled", "module_interface_sms_edit"}


def test_list_is_sorted_by_username(api_client, staff):
    usernames = [user["username"] for user in api_client.get(BASE).json()["users"]]

    assert usernames == sorted(usernames)


def test_list_names_the_accounts_of_each_user(api_client, staff):
    """/staff/ shows a coloured box per account the user is a member of."""
    zeta = f.make_account(name="Zeta Kunde")
    alpha = f.make_account(name="Alpha Kunde")
    member = f.make_user(accounts=[zeta, alpha])
    loner = f.make_user()

    users = {user["id"]: user for user in api_client.get(BASE).json()["users"]}

    assert users[member.pk]["accounts"] == [
        {"id": alpha.pk, "name": "Alpha Kunde"},
        {"id": zeta.pk, "name": "Zeta Kunde"},
    ]
    assert users[loner.pk]["accounts"] == []


def _demo_account():
    from progeo.helper.demo import DEMO_ACCOUNT_HASH, DEMO_ACCOUNT_NAME
    from progeo.v1.models import Account

    account, _ = Account.objects.using(f.DB).get_or_create(
        raw_hash=DEMO_ACCOUNT_HASH, defaults={"name": DEMO_ACCOUNT_NAME},
    )
    return account


def test_list_leaves_out_the_demo_people_and_the_demo_account(api_client, staff):
    """DemoDB and its people are managed by manage.py demo_account only - /staff/ never shows them."""
    demo = _demo_account()
    customer = f.make_account(name=f.unique("Kunde"))
    demo_person = f.make_user(accounts=[demo])
    demo_visitor = f.make_user(perms=("module_demo_enabled",))
    both = f.make_user(accounts=[demo, customer])
    demo_staff = f.make_user(staff=True, accounts=[demo])

    body = api_client.get(BASE).json()
    users = {user["id"]: user for user in body["users"]}

    assert demo_person.pk not in users and demo_visitor.pk not in users
    # Real people who are in DemoDB as well stay - without the DemoDB box.
    assert users[both.pk]["accounts"] == [{"id": customer.pk, "name": customer.name}]
    assert users[demo_staff.pk]["accounts"] == []
    assert demo.pk not in {account["id"] for account in body["account_choices"]}


def test_demo_people_cannot_be_changed_on_staff(api_client, staff):
    demo_person = f.make_user(accounts=[_demo_account()])

    response = api_client.post(BASE + f"{demo_person.pk}/update/", {"email": "neu@progeo.com"}, format="json")

    assert response.json()["reason"] == "Unknown user"
    assert _user(demo_person.pk).email != "neu@progeo.com"


def test_saving_accounts_keeps_the_hidden_demo_membership(api_client, staff):
    demo, customer = _demo_account(), f.make_account()
    member = f.make_user(staff=True, accounts=[demo])

    response = api_client.post(BASE + f"{member.pk}/update/", {"accounts": [customer.pk]}, format="json")

    assert response.status_code == 200, response.json()
    assert set(_user(member.pk).accounts.values_list("pk", flat=True)) == {demo.pk, customer.pk}


def _list_queries(api_client):
    from django.db import connections
    from django.test.utils import CaptureQueriesContext

    with CaptureQueriesContext(connections[f.DB]) as queries:
        assert api_client.get(BASE).status_code == 200
    return len(queries)


def test_list_queries_do_not_grow_with_the_number_of_users(api_client, staff):
    f.make_user(perms=("module_backup_enabled",))
    _list_queries(api_client)  # warm-up: the first request fills the staff user's and content type caches
    before = _list_queries(api_client)

    account = f.make_account()
    for _ in range(5):
        f.make_user(perms=("module_locations_enabled", "module_backup_enabled"), accounts=[account])

    assert _list_queries(api_client) == before


def test_list_permissions_match_has_perm(api_client, staff):
    from django.contrib.auth.models import Group, Permission

    from progeo.v1.models import MODULE_PERMISSION_CODES

    group = Group.objects.using(f.DB).create(name=f.unique("group"))
    group.permissions.add(
        Permission.objects.using(f.DB).get(content_type__app_label="progeo", codename="module_docker_enabled")
    )
    via_group = f.make_user()
    via_group.groups.add(group)
    users = [
        via_group,
        f.make_user(perms=("module_backup_enabled",)),
        f.make_user(perms=("module_backup_enabled",), is_active=False),
        f.make_user(is_superuser=True),
        f.make_user(is_superuser=True, is_active=False),
    ]

    rows = {row["id"]: row["permissions"] for row in api_client.get(BASE).json()["users"]}

    for user in users:
        fresh = _user(user.pk)
        assert rows[user.pk] == {code: fresh.has_perm(f"progeo.{code}") for code in MODULE_PERMISSION_CODES}, user
    assert rows[via_group.pk]["module_docker_enabled"] is True


# -- logged in ----------------------------------------------------------------

def _sessions(api_client):
    return {row["id"]: (row["logged_in"], row["last_activity"]) for row in api_client.get(BASE).json()["users"]}


def test_list_shows_who_is_logged_in(api_client, staff):
    from datetime import timedelta

    from django.utils import timezone
    from rest_framework_simplejwt.token_blacklist.models import OutstandingToken
    from rest_framework_simplejwt.tokens import RefreshToken

    logged_in = f.make_user()
    RefreshToken.for_user(logged_in)
    renewed = RefreshToken.for_user(logged_in)  # the newest token is the last activity
    logged_out = f.make_user()
    RefreshToken.for_user(logged_out).blacklist()
    expired = f.make_user()
    OutstandingToken.objects.using(f.DB).create(
        user=expired, jti=f.unique("jti"), token="x",
        created_at=timezone.now() - timedelta(days=2), expires_at=timezone.now() - timedelta(days=1),
    )
    never = f.make_user()

    sessions = _sessions(api_client)

    newest = OutstandingToken.objects.using(f.DB).get(jti=renewed["jti"]).created_at
    assert sessions[logged_in.pk] == (True, newest.isoformat())
    assert sessions[logged_out.pk] == (False, None)
    assert sessions[expired.pk] == (False, None)
    assert sessions[never.pk] == (False, None)


def test_password_reset_logs_the_user_out(api_client, staff):
    from rest_framework_simplejwt.tokens import RefreshToken

    target = f.make_user()
    RefreshToken.for_user(target)
    assert _sessions(api_client)[target.pk][0] is True

    assert api_client.post(f"{BASE}{target.pk}/password/", {}, format="json").json()["success"] is True

    assert _sessions(api_client)[target.pk] == (False, None)


def test_update_payload_has_the_session_state(api_client, staff):
    from rest_framework_simplejwt.tokens import RefreshToken

    target = f.make_user()
    RefreshToken.for_user(target)

    body = api_client.post(f"{BASE}{target.pk}/update/", {"email": "x@progeo.com"}, format="json").json()

    assert body["user"]["logged_in"] is True
    assert body["user"]["last_activity"]


def test_superuser_may_grant_every_code(api_client, superuser):
    from progeo.v1.models import MODULE_PERMISSION_CODES

    assert api_client.get(BASE).json()["grantable_codes"] == sorted(MODULE_PERMISSION_CODES)


# -- create ------------------------------------------------------------------

def test_create_generates_a_password_and_grants_only_own_permissions(api_client, staff):
    name = f.unique("new")

    body = api_client.post(
        BASE,
        {"username": f"  {name} ", "email": f"{name}@progeo.com",
         "permissions": ["module_locations_enabled", "module_backup_enabled"]},
        format="json",
    ).json()

    assert body["success"] is True, body
    created = User.objects.using(f.DB).get(username=name)
    assert body["user"]["id"] == created.pk
    assert len(body["generated_password"]) == 16
    assert created.check_password(body["generated_password"])
    assert body["denied_permissions"] == ["module_backup_enabled"]
    assert _codes(created) == {"module_locations_enabled"}


def test_create_with_explicit_password_does_not_echo_it(api_client, staff):
    name = f.unique("pw")

    body = api_client.post(BASE, {"username": name, "password": "Given-Pa55word"}, format="json").json()

    assert body["generated_password"] is None
    assert User.objects.using(f.DB).get(username=name).check_password("Given-Pa55word")


@pytest.mark.parametrize(
    "payload, reason",
    [
        ({"username": "   "}, "email is required"),
        ({}, "email is required"),
        ({"username": "{taken}"}, "Username '{taken}' already exists"),
        ({"username": "{fresh}", "email": "not-an-email"}, "invalid email address"),
    ],
)
def test_create_validation(api_client, staff, payload, reason):
    taken = f.make_user().username
    fresh = f.unique("fresh")
    payload = {key: value.format(taken=taken, fresh=fresh) for key, value in payload.items()}

    response = api_client.post(BASE, payload, format="json")

    assert response.status_code == 400
    assert response.json()["reason"] == reason.format(taken=taken)
    assert not User.objects.using(f.DB).filter(username=fresh).exists()


def test_create_takes_the_email_address_as_login_name(api_client, staff):
    """The portal sends no username any more - the address is the login name."""
    email = f"{f.unique('mail')}@progeo.com"

    body = api_client.post(BASE, {"email": email}, format="json").json()

    assert body["success"] is True, body
    assert User.objects.using(f.DB).get(pk=body["user"]["id"]).username == email


def test_create_refuses_an_email_address_in_use(api_client, staff):
    taken = f.make_user(email=f"{f.unique('taken')}@progeo.com").email

    response = api_client.post(BASE, {"email": taken.upper()}, format="json").json()

    assert response["reason"] == "A user with this email address already exists"
    assert User.objects.using(f.DB).filter(email__iexact=taken).count() == 1


@pytest.mark.parametrize("password", ["Ab1!xyz", "alllowercaseonly", "ALLUPPERCASE123", "lower-and-symbols!"])
def test_create_refuses_a_weak_password(api_client, staff, password):
    """As in the profile (helper/password_rules.py): 8 characters, three of four kinds."""
    from progeo.helper.password_rules import WEAK_REASON

    email = f"{f.unique('weak')}@progeo.com"

    response = api_client.post(BASE, {"email": email, "password": password}, format="json")

    assert (response.status_code, response.json()["reason"]) == (400, WEAK_REASON)
    assert not User.objects.using(f.DB).filter(email=email).exists()


def test_create_runs_the_password_validators_too(api_client, staff):
    """Strong enough by the rule, but Django's validators refuse it (too like the address)."""
    email = f"{f.unique('similar')}@progeo.com"

    response = api_client.post(BASE, {"email": email, "password": f"{email}X1"}, format="json").json()

    assert response["success"] is False
    assert response["code"] == "password" and response["errors"]


def test_generated_passwords_always_pass_the_rule():
    from progeo.helper.password_rules import generate_password, is_minimally_strong

    assert all(is_minimally_strong(generate_password()) for _ in range(500))


def test_staff_cannot_create_superusers(api_client, staff):
    name = f.unique("sneaky")

    body = api_client.post(BASE, {"username": name, "is_superuser": True, "is_staff": True}, format="json").json()

    created = User.objects.using(f.DB).get(username=name)
    assert created.is_staff is True
    assert created.is_superuser is False
    assert body["user"]["is_superuser"] is False


def test_superuser_can_create_superusers(api_client, superuser):
    name = f.unique("root")

    api_client.post(BASE, {"username": name, "is_superuser": True}, format="json")

    assert User.objects.using(f.DB).get(username=name).is_superuser is True


def test_create_inactive_user(api_client, staff):
    name = f.unique("inactive")

    api_client.post(BASE, {"username": name, "is_active": False}, format="json")

    assert User.objects.using(f.DB).get(username=name).is_active is False


# -- update ------------------------------------------------------------------

def test_update_email_and_flags(api_client, staff):
    target = f.make_user()

    body = api_client.post(
        f"{BASE}{target.pk}/update/", {"email": " x@progeo.com ", "is_staff": True, "is_active": False}, format="json"
    ).json()

    assert body["success"] is True
    target = _user(target.pk)
    assert (target.email, target.is_staff, target.is_active) == ("x@progeo.com", True, False)


@pytest.mark.parametrize("method", ["put", "patch"])
def test_update_accepts_put_and_patch(api_client, staff, method):
    target = f.make_user()

    getattr(api_client, method)(f"{BASE}{target.pk}/update/", {"email": "p@progeo.com"}, format="json")

    assert _user(target.pk).email == "p@progeo.com"


@pytest.mark.parametrize("email", ["nope", "a@", "@b.de"])
def test_update_rejects_invalid_email(api_client, staff, email):
    target = f.make_user(email="keep@progeo.com")

    response = api_client.post(f"{BASE}{target.pk}/update/", {"email": email}, format="json")

    assert response.status_code == 400
    assert _user(target.pk).email == "keep@progeo.com"


@pytest.mark.parametrize("email", ["", "   ", None])
def test_update_with_empty_email_clears_it(api_client, staff, email):
    target = f.make_user(email="old@progeo.com")

    body = api_client.post(f"{BASE}{target.pk}/update/", {"email": email}, format="json").json()

    assert body["success"] is True
    assert _user(target.pk).email == ""


def test_update_unknown_user(api_client, staff):
    response = api_client.post(f"{BASE}999999999/update/", {"email": "a@b.de"}, format="json")

    assert response.json() == {"reason": "Unknown user", "success": False}


def test_update_replaces_permissions_with_grantable_ones(api_client, staff):
    target = f.make_user(perms=("module_backup_enabled", "module_devices_enabled"))

    body = api_client.post(
        f"{BASE}{target.pk}/update/", {"permissions": ["module_locations_enabled", "module_docker_enabled"]},
        format="json",
    ).json()

    assert body["denied_permissions"] == ["module_docker_enabled"]
    # All module permissions are replaced, even ones the admin can't grant.
    assert _codes(target) == {"module_locations_enabled"}


def test_update_without_permissions_key_keeps_them(api_client, staff):
    target = f.make_user(perms=("module_backup_enabled",))

    api_client.post(f"{BASE}{target.pk}/update/", {"email": "k@progeo.com"}, format="json")

    assert _codes(target) == {"module_backup_enabled"}


def test_staff_cannot_demote_a_superuser(api_client, staff):
    target = f.make_user(staff=True, is_superuser=True)

    response = api_client.post(f"{BASE}{target.pk}/update/", {"is_staff": False}, format="json")

    assert response.json()["reason"] == "Only superusers may modify superusers"
    assert _user(target.pk).is_staff is True


def test_staff_superuser_flag_is_ignored(api_client, staff):
    target = f.make_user()

    api_client.post(f"{BASE}{target.pk}/update/", {"is_superuser": True}, format="json")

    assert _user(target.pk).is_superuser is False


def test_superuser_cannot_remove_own_superuser_status(api_client, superuser):
    response = api_client.post(f"{BASE}{superuser.pk}/update/", {"is_superuser": False}, format="json")

    assert response.json()["reason"] == "You cannot remove your own superuser status"
    assert _user(superuser.pk).is_superuser is True


def test_cannot_deactivate_yourself(api_client, staff):
    response = api_client.post(f"{BASE}{staff.pk}/update/", {"is_active": False}, format="json")

    assert response.json()["reason"] == "You cannot deactivate yourself"
    assert _user(staff.pk).is_active is True


# -- password reset ----------------------------------------------------------

def test_password_reset_returns_a_working_new_password(api_client, staff):
    target = f.make_user()
    target.set_password("old-password")
    target.save(using=f.DB)

    body = api_client.post(f"{BASE}{target.pk}/password/").json()

    assert body["success"] is True
    assert body["user_id"] == target.pk
    refreshed = _user(target.pk)
    assert refreshed.check_password(body["new_password"])
    assert not refreshed.check_password("old-password")


def test_staff_cannot_reset_superuser_password(api_client, staff):
    target = f.make_user(is_superuser=True)

    body = api_client.post(f"{BASE}{target.pk}/password/").json()

    assert body == {"reason": "Only superusers may reset superuser passwords", "success": False}


def test_superuser_can_reset_superuser_password(api_client, superuser):
    target = f.make_user(is_superuser=True)

    assert api_client.post(f"{BASE}{target.pk}/password/").json()["success"] is True


def test_password_reset_unknown_user(api_client, staff):
    assert api_client.post(f"{BASE}999999999/password/").json()["reason"] == "Unknown user"


# -- delete ------------------------------------------------------------------

def test_delete_user(api_client, staff):
    target = f.make_user()

    body = api_client.post(f"{BASE}{target.pk}/delete/").json()

    assert body == {"deleted": target.username, "success": True}
    assert not User.objects.using(f.DB).filter(pk=target.pk).exists()


@pytest.mark.parametrize(
    "who, reason",
    [("self", "You cannot delete your own account"), ("superuser", "Only superusers may delete superusers"),
     ("unknown", "Unknown user")],
)
def test_delete_refusals(api_client, staff, who, reason):
    pk = {"self": staff.pk, "superuser": f.make_user(is_superuser=True).pk, "unknown": 999999999}[who]

    body = api_client.post(f"{BASE}{pk}/delete/").json()

    assert body == {"reason": reason, "success": False}
    if who != "unknown":
        assert User.objects.using(f.DB).filter(pk=pk).exists()


def test_superuser_can_delete_superuser(api_client, superuser):
    target = f.make_user(is_superuser=True)

    assert api_client.post(f"{BASE}{target.pk}/delete/").json()["success"] is True
    assert not User.objects.using(f.DB).filter(pk=target.pk).exists()


def _language(user_id):
    from progeo.v1.models import UserProfile

    return UserProfile.objects.using(f.DB).filter(user_id=user_id).values_list("language", flat=True).first()


def test_a_new_user_starts_in_the_language_of_its_creator(api_client, staff):
    from progeo.v1.models import UserProfile

    UserProfile.objects.using(f.DB).update_or_create(user_id=staff.pk, defaults={"language": "en"})

    body = api_client.post(BASE, {"email": f"{f.unique('lang')}@progeo.com"}, format="json").json()

    assert body["success"] is True, body
    assert _language(body["user"]["id"]) == "en"


def test_a_creator_without_a_language_passes_on_the_portal_language(api_client, staff):
    body = api_client.post(
        BASE, {"email": f"{f.unique('lang')}@progeo.com"}, format="json", HTTP_ACCEPT_LANGUAGE="en",
    ).json()

    assert body["success"] is True, body
    assert _language(body["user"]["id"]) == "en"
