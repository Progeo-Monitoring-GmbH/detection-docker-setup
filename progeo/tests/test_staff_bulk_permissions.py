"""/staff/: permissions of several ticked users at once
(/api/auth-support/staff/users/permissions/) - for whoever edits a single
user's permissions: staff with module_admin_staff_enabled, customer admins."""
import pytest
from django.contrib.auth.models import User

from progeo.tests import factories as f

URL = "/api/auth-support/staff/users/permissions/"


def _codes(user):
    return set(
        User.objects.using(f.DB).get(pk=user.pk)
        .user_permissions.filter(content_type__app_label="progeo").values_list("codename", flat=True)
    )


def _editor(api_client, *perms, **fields):
    user = f.make_user(staff=True, perms=("module_admin_staff_enabled", *perms), **fields)
    api_client.force_authenticate(user=user)
    return user


def test_staff_grants_and_revokes_for_every_selected_user(api_client):
    _editor(api_client, "module_locations_enabled", "module_devices_enabled")
    first = f.make_user(perms=("module_devices_enabled", "module_backup_enabled"))
    second = f.make_user(perms=("module_backup_enabled",))
    untouched = f.make_user(perms=("module_devices_enabled",))

    response = api_client.post(URL, {
        "user_ids": [first.pk, second.pk],
        "grant": ["module_locations_enabled"],
        "revoke": ["module_devices_enabled"],
    }, format="json")

    assert response.status_code == 200
    body = response.json()
    assert sorted(body["updated"]) == sorted([first.username, second.username])
    assert body["skipped"] == [] and body["denied_permissions"] == []
    # Only the named codes change - module_backup_enabled stays.
    assert _codes(first) == {"module_locations_enabled", "module_backup_enabled"}
    assert _codes(second) == {"module_locations_enabled", "module_backup_enabled"}
    assert _codes(untouched) == {"module_devices_enabled"}


def test_codes_the_editor_cannot_grant_are_refused_and_left_alone(api_client):
    _editor(api_client, "module_locations_enabled")
    target = f.make_user(perms=("module_backup_enabled",))

    body = api_client.post(URL, {
        "user_ids": [target.pk],
        "grant": ["module_locations_enabled", "module_docker_enabled"],
        "revoke": ["module_backup_enabled"],
    }, format="json").json()

    assert body["denied_permissions"] == ["module_backup_enabled", "module_docker_enabled"]
    assert _codes(target) == {"module_locations_enabled", "module_backup_enabled"}


def test_staff_without_user_management_is_refused(api_client):
    api_client.force_authenticate(user=f.make_user(staff=True, perms=("module_locations_enabled",)))
    target = f.make_user()

    response = api_client.post(URL, {"user_ids": [target.pk], "grant": ["module_admin_staff_enabled"]}, format="json")

    assert response.status_code == 403
    assert response.json()["missing_permissions"] == ["module_admin_staff_enabled"]
    assert _codes(target) == set()


def test_a_user_without_admin_role_is_refused(api_client):
    api_client.force_authenticate(user=f.make_user(perms=("module_admin_staff_enabled", "module_locations_enabled")))
    target = f.make_user()

    response = api_client.post(URL, {"user_ids": [target.pk], "grant": ["module_locations_enabled"]}, format="json")

    assert response.status_code == 403
    assert _codes(target) == set()


def test_superusers_are_skipped_for_staff(api_client):
    _editor(api_client, "module_locations_enabled")
    boss = f.make_user(staff=True, is_superuser=True)
    target = f.make_user()
    before = _codes(boss)

    body = api_client.post(URL, {
        "user_ids": [boss.pk, target.pk], "grant": ["module_locations_enabled"],
    }, format="json").json()

    assert body["updated"] == [target.username]
    assert body["skipped"] == [{"username": boss.username, "reason": "superuser"}]
    assert _codes(boss) == before


def test_a_customer_admin_changes_only_the_customers_of_their_accounts(api_client):
    account, other_account = f.make_account(), f.make_account()
    admin = f.make_user(
        perms=("module_customer_admin_enabled", "module_locations_enabled"),
        accounts=[account],
    )
    api_client.force_authenticate(user=admin)
    customer = f.make_user(accounts=[account])
    stranger = f.make_user(accounts=[other_account])

    body = api_client.post(URL, {
        "user_ids": [customer.pk, stranger.pk],
        "grant": ["module_locations_enabled", "module_customer_admin_enabled"],
    }, format="json").json()

    assert body["updated"] == [customer.username]
    # The customer admin permission only staff grant.
    assert body["denied_permissions"] == ["module_customer_admin_enabled"]
    assert _codes(customer) == {"module_locations_enabled"}
    assert _codes(stranger) == set()


@pytest.mark.parametrize("payload, reason", [
    ({"grant": ["module_locations_enabled"]}, "No users selected"),
    ({"user_ids": ["x"], "grant": ["module_locations_enabled"]}, "Invalid user ids"),
    ({"user_ids": [1], "grant": "module_locations_enabled"}, "grant and revoke must be lists of permission codes"),
    ({"user_ids": [1], "grant": ["module_nonsense"]}, "Unknown permissions: module_nonsense"),
    ({"user_ids": [1], "grant": ["module_locations_enabled"], "revoke": ["module_locations_enabled"]},
     "Granted and revoked at once: module_locations_enabled"),
    ({"user_ids": [1]}, "No permission changes"),
    ({"changes": []}, "No changes"),
    ({"changes": "x"}, "No changes"),
    ({"changes": ["x"]}, "Invalid change"),
    ({"changes": [{"user_ids": [1]}]}, "No permission changes"),
])
def test_invalid_requests_change_nothing(api_client, payload, reason):
    _editor(api_client, "module_locations_enabled")

    response = api_client.post(URL, payload, format="json")

    assert response.status_code == 400
    assert response.json()["reason"] == reason


def test_several_changes_are_saved_together(api_client):
    _editor(api_client, "module_locations_enabled", "module_devices_enabled", "module_backup_enabled")
    first = f.make_user(perms=("module_devices_enabled",))
    second = f.make_user(perms=("module_backup_enabled",))

    response = api_client.post(URL, {"changes": [
        {"user_ids": [first.pk], "grant": ["module_locations_enabled"], "revoke": ["module_devices_enabled"]},
        {"user_ids": [second.pk], "grant": ["module_devices_enabled"]},
        {"user_ids": [first.pk, second.pk], "revoke": ["module_backup_enabled"]},
    ]}, format="json")

    assert response.status_code == 200
    body = response.json()
    assert sorted(body["updated"]) == sorted([first.username, second.username])
    assert _codes(first) == {"module_locations_enabled"}
    assert _codes(second) == {"module_devices_enabled"}


def test_one_bad_change_refuses_them_all(api_client):
    _editor(api_client, "module_locations_enabled")
    target = f.make_user()

    response = api_client.post(URL, {"changes": [
        {"user_ids": [target.pk], "grant": ["module_locations_enabled"]},
        {"user_ids": [target.pk], "grant": ["module_nonsense"]},
    ]}, format="json")

    assert response.status_code == 400
    assert response.json()["reason"] == "Unknown permissions: module_nonsense"
    assert _codes(target) == set()


def test_changes_with_only_denied_codes_leave_the_user_alone(api_client):
    _editor(api_client, "module_locations_enabled")
    target = f.make_user()
    other = f.make_user()

    body = api_client.post(URL, {"changes": [
        {"user_ids": [target.pk], "grant": ["module_docker_enabled"]},
        {"user_ids": [other.pk], "grant": ["module_locations_enabled"]},
    ]}, format="json").json()

    assert body["updated"] == [other.username]
    assert body["denied_permissions"] == ["module_docker_enabled"]
    assert _codes(target) == set()
    assert _codes(other) == {"module_locations_enabled"}
