"""Host storage report of the admin panel (helper/storage_utils.py): one file
in SETUP_DIR/spec-logs/, the old per-day folders only as a fallback, and the
endpoint /v1/status/admin/storage_info/."""
import json
import os
import sys

import pytest

from progeo.helper import storage_utils
from progeo.tests import factories as f

REPORT = {"generated_at": "2026-12-06T10:00:00+01:00", "storage": {"root": {"used_percent": "41%"}}}


def _write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(data, handle)


def test_the_report_lives_in_spec_logs(tmp_path):
    assert storage_utils.storage_info_path(str(tmp_path)) == str(tmp_path / "spec-logs" / "storage_info.json")


def test_the_current_report_wins_over_the_old_day_folders(tmp_path):
    _write(str(tmp_path / "2026-11-30" / "storage_info.json"), {"old": True})
    _write(str(tmp_path / "spec-logs" / "storage_info.json"), REPORT)

    assert storage_utils.latest_storage_info_path(str(tmp_path)) == str(tmp_path / "spec-logs" / "storage_info.json")


def test_without_a_current_report_the_newest_day_folder_is_read(tmp_path):
    for day in ("2026-07-01", "2026-12-05", "2026-11-30"):
        _write(str(tmp_path / day / "storage_info.json"), {"day": day})
    (tmp_path / "2026-12-06").mkdir()  # an empty day folder does not count
    (tmp_path / "koords").mkdir()
    (tmp_path / "migration").mkdir()

    assert storage_utils.latest_storage_info_path(str(tmp_path)) == str(tmp_path / "2026-12-05" / "storage_info.json")


def test_nothing_there_points_at_the_current_path(tmp_path):
    assert storage_utils.latest_storage_info_path(str(tmp_path / "missing")) == str(
        tmp_path / "missing" / "spec-logs" / "storage_info.json")
    assert storage_utils.latest_storage_info_path(str(tmp_path)) == str(tmp_path / "spec-logs" / "storage_info.json")


@pytest.mark.skipif(sys.platform == "win32", reason="runs the bash script")
def test_collecting_replaces_the_one_report(tmp_path):
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

    first = storage_utils.collect_storage_info_to_file(str(tmp_path), project_root)
    second = storage_utils.collect_storage_info_to_file(str(tmp_path), project_root)

    assert first["path"] == second["path"] == str(tmp_path / "spec-logs" / "storage_info.json")
    assert second["storage_info"]["storage"]["root"]["total_bytes"] > 0
    assert sorted(os.listdir(tmp_path / "spec-logs")) == ["storage_info.json"]


def test_the_endpoint_reads_the_spec_logs_report(api_client, settings, tmp_path):
    settings.SETUP_DIR = str(tmp_path)
    _write(str(tmp_path / "spec-logs" / "storage_info.json"), REPORT)
    staff = f.make_user(staff=True, perms=("module_admin_panel", "module_admin_enabled", "module_admin_storage"),
                        email="kai.kunde@progeo.com")
    api_client.force_authenticate(user=staff)

    body = api_client.get("/v1/status/admin/storage_info/").json()

    assert body["exists"] is True
    assert body["path"] == str(tmp_path / "spec-logs" / "storage_info.json")
    assert body["storage_info"] == REPORT
