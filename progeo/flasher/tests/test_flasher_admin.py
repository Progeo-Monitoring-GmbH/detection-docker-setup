"""The admin pages of the LUA Flasher (progeo/flasher/admin.py): every page
loads without showing a secret; the values only on an explicit, logged
click, for who holds the permission."""

import pytest
from django.test import Client
from django.utils import timezone

from progeo.flasher import crypto
from progeo.flasher.models import (
    FlasherAssignment,
    FlasherAudit,
    FlasherProfile,
    FlasherProfileVersion,
    RouterBackup,
    RouterCredentials,
    RouterRecord,
    RouterReport,
)
from progeo.tests import factories as f

pytestmark = pytest.mark.django_db

PASSWORD = "Admin-sieht-das-nicht-1234"
WIFI_PWD = "Profil-WLAN-5678"
BACKUP = b"backup bytes with option key 'Backup-Key-91'"


@pytest.fixture
def rows():
    router = RouterRecord.objects.using(f.DB).create(serial="6009511745", model="RUT901",
                                                     access={"ssid": "smartex7011-1"})
    credentials = RouterCredentials.objects.using(f.DB).create(
        router=router, version=1, secret=crypto.encrypt_json({"password": PASSWORD}), changed_fields=["password"])
    report = RouterReport.objects.using(f.DB).create(router=router, created=timezone.now(), created_text="t",
                                                     data={"firmware": "RUT9M", "steps_done": ["wifi"]})
    backup = RouterBackup.objects.using(f.DB).create(
        router=router, created=timezone.now(), created_text="t", file_name="backup.tar.gz", size=len(BACKUP),
        sha256="0", content=crypto.encrypt_bytes(BACKUP))
    profile = FlasherProfile.objects.using(f.DB).create(kind="lua", name="7011-01", project_id="7011", version=1,
                                                        updated_at=timezone.now())
    FlasherProfileVersion.objects.using(f.DB).create(
        profile=profile, version=1, kind="lua", name="7011-01", project_id="7011",
        content=crypto.encrypt_json({"config": {"wifi": {"pwd": WIFI_PWD}}, "config_py": None}))
    version = FlasherProfileVersion.objects.using(f.DB).get(profile=profile, version=1)
    FlasherAudit.objects.using(f.DB).create(action="router_saved", serial=router.serial)
    assignment = FlasherAssignment.objects.using(f.DB).create(
        user=f.make_user(username=f.unique("flasher-admin-tech"), email="flasher-admin-tech@progeo.com"),
        profile=profile)
    return {"router": router, "credentials": credentials, "report": report, "backup": backup, "profile": profile,
            "version": version, "assignment": assignment}


def client_for(user):
    client = Client()
    client.force_login(user)
    return client


@pytest.fixture
def superuser_client():
    return client_for(f.make_user(staff=True, is_superuser=True))


def get(client, path):
    return client.get(f"/aadmin/flasher/{path}", secure=True)


@pytest.mark.parametrize("path", [
    "routerrecord/", "routercredentials/", "routerreport/", "routerbackup/", "flasherprofile/",
    "flasherprofileversion/", "flasherassignment/", "flasheraudit/",
])
def test_every_list_loads(superuser_client, rows, path):
    assert get(superuser_client, path).status_code == 200
    assert get(superuser_client, f"{path}?q=7011").status_code == 200


def test_the_detail_pages_load_without_secrets(superuser_client, rows):
    pages = [
        get(superuser_client, f"routerrecord/{rows['router'].pk}/change/"),
        get(superuser_client, f"routerreport/{rows['report'].pk}/change/"),
        get(superuser_client, f"flasherprofile/{rows['profile'].pk}/change/"),
        get(superuser_client, f"routercredentials/{rows['credentials'].pk}/change/"),
        get(superuser_client, f"routerbackup/{rows['backup'].pk}/change/"),
        get(superuser_client, f"flasherprofileversion/{rows['version'].pk}/change/"),
        get(superuser_client, f"flasherassignment/{rows['assignment'].pk}/change/"),
        get(superuser_client, "routercredentials/"),
        get(superuser_client, "flasherprofileversion/"),
    ]
    for page in pages:
        assert page.status_code == 200
        text = page.content.decode()
        assert PASSWORD not in text and WIFI_PWD not in text
    assert "anzeigen (wird protokolliert)" in pages[0].content.decode()


@pytest.mark.parametrize("path, key, link", [
    ("routercredentials", "credentials", "anzeigen (wird protokolliert)"),
    ("routerbackup", "backup", "herunterladen (wird protokolliert)"),
    ("flasherprofileversion", "version", "anzeigen (wird protokolliert)"),
])
def test_the_secret_stores_only_link_to_the_logged_click(superuser_client, rows, path, key, link):
    page = get(superuser_client, f"{path}/{rows[key].pk}/change/").content.decode()

    assert link in page
    assert 'name="_save"' not in page
    stored = (rows["credentials"].secret, rows["backup"].content, rows["version"].content)
    for secret in (PASSWORD, WIFI_PWD, "Backup-Key-91", *stored):
        assert secret not in page
    assert get(superuser_client, f"{path}/add/").status_code == 403
    assert get(superuser_client, f"{path}/{rows[key].pk}/delete/").status_code == 403
    assert not FlasherAudit.objects.using(f.DB).exclude(action="router_saved").exists()


def test_credentials_only_after_the_click_and_it_is_logged(superuser_client, rows):
    url = f"routerrecord/{rows['router'].pk}/credentials/1/"

    page = get(superuser_client, url)
    assert page.status_code == 200
    assert PASSWORD not in page.content.decode()
    assert not FlasherAudit.objects.using(f.DB).filter(action="credentials_revealed").exists()

    shown = superuser_client.post(f"/aadmin/flasher/{url}", secure=True)
    assert PASSWORD in shown.content.decode()
    assert FlasherAudit.objects.using(f.DB).filter(action="credentials_revealed", serial="6009511745").count() == 1


def test_staff_need_the_credentials_permission_for_the_values(rows):
    staff = client_for(f.make_user(staff=True))
    url = f"/aadmin/flasher/routerrecord/{rows['router'].pk}/credentials/1/"
    assert staff.post(url, secure=True).status_code == 403

    allowed = client_for(f.make_user(staff=True, perms=("module_routers_credentials",)))
    assert PASSWORD in allowed.post(url, secure=True).content.decode()


def test_the_backup_download_is_logged(superuser_client, rows):
    url = f"/aadmin/flasher/routerrecord/{rows['router'].pk}/backup/{rows['backup'].pk}/"
    assert b"Backup-Key-91" not in superuser_client.get(url, secure=True).content

    response = superuser_client.post(url, secure=True)

    assert response.content == BACKUP
    assert "backup.tar.gz" in response["Content-Disposition"]
    assert FlasherAudit.objects.using(f.DB).filter(action="backup_downloaded").count() == 1


def test_a_profile_version_only_after_the_click(superuser_client, rows):
    url = f"/aadmin/flasher/flasherprofile/{rows['profile'].pk}/version/1/"
    assert WIFI_PWD not in superuser_client.get(url, secure=True).content.decode()

    assert WIFI_PWD in superuser_client.post(url, secure=True).content.decode()
    assert FlasherAudit.objects.using(f.DB).filter(action="profile_revealed").count() == 1


def test_an_unreadable_version_says_so(superuser_client, rows):
    RouterCredentials.objects.using(f.DB).filter(pk=rows["credentials"].pk).update(secret="fernet:kaputt")
    url = f"/aadmin/flasher/routerrecord/{rows['router'].pk}/credentials/1/"
    assert "Nicht entschlüsselbar" in superuser_client.post(url, secure=True).content.decode()
    # Nothing was changed.
    assert RouterCredentials.objects.using(f.DB).get().secret == "fernet:kaputt"
