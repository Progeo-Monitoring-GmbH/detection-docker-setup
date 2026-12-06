"""Host storage information for the admin panel's storage tile.

collect_storage_info.sh measures the root and media file systems and the size
of media/ and the log directory; the hourly task (tasks.collect_host_storage_info)
keeps only the latest report, in SETUP_DIR/spec-logs/storage_info.json.
Grafana (node-exporter, compose profile "monitoring") has the history of the
disks - this file is for the installations without it, and for the directory
sizes node-exporter does not measure.

Until 2026-12 a report was written per day to SETUP_DIR/<YYYY-MM-DD>/; the
newest of those folders is still read while no new report exists.
"""

import json
import os
import re
import subprocess

from progeo.helper.basics import save_check_dir

SPEC_LOGS_DIR = "spec-logs"
STORAGE_INFO_FILE = "storage_info.json"
_DATE_FOLDER = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def storage_info_path(setup_dir: str) -> str:
    """Where collect_storage_info_to_file writes the report."""
    return os.path.join(setup_dir, SPEC_LOGS_DIR, STORAGE_INFO_FILE)


def latest_storage_info_path(setup_dir: str) -> str:
    """The report to show: the current one, else the newest of the old
    per-day folders (SETUP_DIR/<YYYY-MM-DD>/), else the current path (missing)."""
    current = storage_info_path(setup_dir)
    if os.path.exists(current) or not os.path.isdir(setup_dir):
        return current
    dated = sorted(
        (item for item in os.listdir(setup_dir)
         if _DATE_FOLDER.match(item) and os.path.isfile(os.path.join(setup_dir, item, STORAGE_INFO_FILE))),
        reverse=True,
    )
    return os.path.join(setup_dir, dated[0], STORAGE_INFO_FILE) if dated else current


def collect_storage_info_to_file(output_dir: str, project_root: str) -> dict:
    """Run the storage-info script and write its JSON report to
    storage_info_path(output_dir) - replaced at once, so the admin panel never
    reads a half-written file.

    Returns a dict with the report path and parsed payload.
    """
    script_candidates = [
        os.path.join(project_root, "docker", "backend", "scripts", "collect_storage_info.sh"),
        os.path.join(project_root, "scripts", "collect_storage_info.sh"),
    ]
    script_path = next((path for path in script_candidates if os.path.isfile(path)), None)
    if not script_path:
        raise FileNotFoundError(
            "Storage info script not found. Checked: "
            + ", ".join(script_candidates)
        )
    output_path = storage_info_path(output_dir)
    save_check_dir(os.path.dirname(output_path))
    partial_path = f"{output_path}.partial"

    env = os.environ.copy()
    env["PROJECT_ROOT"] = project_root
    env["OUTPUT_PATH"] = partial_path

    result = subprocess.run(
        ["bash", script_path],
        capture_output=True,
        text=True,
        timeout=45,
        check=False,
        env=env,
    )
    if result.returncode != 0:
        raise RuntimeError(
            "collect_storage_info.sh failed "
            f"with code={result.returncode}, stderr={result.stderr.strip()}"
        )

    with open(partial_path, encoding="utf-8") as storage_file:
        payload = json.load(storage_file)
    os.replace(partial_path, output_path)

    return {
        "ok": True,
        "path": output_path,
        "storage_info": payload,
        "stdout": (result.stdout or "").strip(),
    }
