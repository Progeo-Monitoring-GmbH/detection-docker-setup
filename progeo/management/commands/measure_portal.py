"""Reproducible load-time measurement of the portal with the demo account.

Logs in by the demo link (AGENT_DEMO_TOKEN in .env, or --token) against a
running portal - by default the live one - and measures, the same way each
time, so runs of different days compare:

- api: the requests of the status page per demo project, one after the
  other over one kept-alive connection - time to the first byte, total time,
  bytes on the wire (gzip) and unpacked;
- browser: the pages in headless Chromium (frontend/e2e/perf/measure-portal.mjs,
  needs frontend/node_modules): full page loads of the status pages, the
  location overview, client-side switches between the projects and returns
  to them - time until the plan is drawn, until the page has settled,
  requests, duplicate requests, kilobytes, time to the first heatmap
  answer and the slowest request of each page.

Each run starts cold on the client (new browser, nothing kept); the first
run may also meet cold server caches, the later ones show the warm state -
the summary keeps "first" and "repeat" apart. Results go to
perf/portal/<UTC time>-<label>.json (raw rows and the summary).

    manage.py measure_portal --label before
    manage.py measure_portal --label after-deploy --runs 5
    manage.py measure_portal --compare perf/portal/A.json perf/portal/B.json

Every demo login counts as an opening of the demo link and starts a demo
session (demo usage statistics) - one per run plus one for the api part.
"""
import gzip
import http.client
import json
import os
import re
import shutil
import statistics
import subprocess
import tempfile
import time
import urllib.parse
from datetime import UTC, datetime
from pathlib import Path

from django.conf import settings
from django.core.management.base import CommandError

from progeo.helper.login_warmup import history_window
from progeo.management.commands._base import BaseCommand

# Bumped when what is measured changes - --compare warns across versions.
MEASURE_VERSION = 1
DEFAULT_BASE = "https://dashboard.progeo.com"
BROWSER_SCRIPT = Path(settings.BASE_DIR) / "frontend" / "e2e" / "perf" / "measure-portal.mjs"
# The status page's default range and the lead before it (frontend recentWindow).
RECENT_DAYS, RECENT_LEAD_DAYS = 7, 2
CLUSTER_DAYS, COMPUTED_CLUSTER_DAYS = 90, 7


class Command(BaseCommand):
    help = __doc__

    def add_arguments(self, parser):
        parser.add_argument("--base", default=DEFAULT_BASE, help=f"portal URL (default {DEFAULT_BASE})")
        parser.add_argument("--label", default="run", help="name of the result file, e.g. before / after-deploy")
        parser.add_argument("--runs", type=int, default=3, help="repetitions (default 3)")
        parser.add_argument("--projects", default="", help="demo project numbers, comma separated (default: all)")
        parser.add_argument("--token", default="", help="demo link token (default AGENT_DEMO_TOKEN)")
        parser.add_argument("--out", default=str(Path(settings.BASE_DIR) / "perf" / "portal"), help="result folder")
        parser.add_argument("--no-api", action="store_true", help="skip the api part")
        parser.add_argument("--no-browser", action="store_true", help="skip the browser part")
        parser.add_argument("--compare", nargs=2, metavar=("BEFORE", "AFTER"), help="compare two result files")

    def handle(self, *args, **options):
        if options["compare"]:
            self._compare(*options["compare"])
            return
        token = options["token"] or _demo_token()
        if not token:
            raise CommandError("No demo token: set AGENT_DEMO_TOKEN in .env or pass --token")
        base = options["base"].rstrip("/")
        client = _Client(base)
        access = client.demo_login(token)
        projects = [int(p) for p in options["projects"].split(",") if p.strip()] or client.demo_projects(access)
        if not projects:
            raise CommandError("The demo account has no projects")
        result = {
            "version": MEASURE_VERSION,
            "label": options["label"],
            "measured_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "base": base,
            "frontend_build": client.frontend_build(),
            "runs": options["runs"],
            "projects": projects,
            "api": [],
            "browser": [],
        }
        self.stdout.write(f"{base} - build {result['frontend_build']} - projects {projects} - {options['runs']} runs")
        if not options["no_api"]:
            result["api"] = self._api(client, access, projects, options["runs"])
        if not options["no_browser"]:
            result["browser"] = self._browser(base, token, projects, options["runs"])
        result["summary"] = _summary(result)
        out = Path(options["out"])
        out.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(UTC).strftime("%Y%m%d-%H%M")
        path = out / f"{stamp}-{re.sub(r'[^A-Za-z0-9_.-]', '_', options['label'])}.json"
        path.write_text(json.dumps(result, indent=1), encoding="utf-8")
        self._print_summary(result["summary"])
        self.stdout.write(self.style.SUCCESS(f"written: {path}"))

    # -- api ---------------------------------------------------------------

    def _api(self, client, access, projects, runs):
        rows = []
        for run in range(runs):
            for project in projects:
                for name, timing in _status_requests(client, access, project):
                    row = {"run": run, "project": project, "request": name, **timing}
                    rows.append(row)
                    self.stdout.write(
                        f"api  run {run} {project} {name:<18} {row['ms']:7.0f} ms  ttfb {row['ttfb_ms']:6.0f}  "
                        f"{row['wire_kb']:7.1f} KB wire  {row['kb']:8.1f} KB  {row['status']}"
                    )
        return rows

    # -- browser -----------------------------------------------------------

    def _browser(self, base, token, projects, runs):
        node = shutil.which("node")
        if not node or not BROWSER_SCRIPT.exists():
            self.stderr.write("browser part skipped: node or frontend/e2e/perf/measure-portal.mjs missing")
            return []
        with tempfile.TemporaryDirectory() as folder:
            out = Path(folder) / "browser.json"
            config = {"base": base, "projects": projects, "runs": runs, "out": str(out)}
            env = {**os.environ, "MEASURE_CONFIG": json.dumps(config), "MEASURE_TOKEN": token}
            process = subprocess.run(  # our own script, fixed arguments
                [node, str(BROWSER_SCRIPT)], env=env, cwd=BROWSER_SCRIPT.parent, capture_output=True, text=True,
                timeout=runs * len(projects) * 4 * 130 + 300,
            )
            for line in process.stdout.splitlines():
                self.stdout.write(f"browser {line}")
            if process.returncode != 0 or not out.exists():
                raise CommandError(f"browser part failed: {process.stderr[-2000:]}")
            return json.loads(out.read_text(encoding="utf-8"))

    # -- output ------------------------------------------------------------

    def _print_summary(self, summary):
        self.stdout.write("\nmedians (first run / repeated runs):")
        for key, values in summary.items():
            self.stdout.write(f"  {key:<42} {_fmt(values.get('first'))} / {_fmt(values.get('repeat'))}")

    def _compare(self, before_path, after_path):
        before = json.loads(Path(before_path).read_text(encoding="utf-8"))
        after = json.loads(Path(after_path).read_text(encoding="utf-8"))
        if before.get("version") != after.get("version"):
            self.stderr.write(f"different measurement versions ({before.get('version')} / {after.get('version')})")
        self.stdout.write(
            f"{before['label']} ({before['measured_at']}, build {before.get('frontend_build')})  ->  "
            f"{after['label']} ({after['measured_at']}, build {after.get('frontend_build')})"
        )
        for part in ("first", "repeat"):
            self.stdout.write(f"\n{part} run(s):")
            self.stdout.write(f"  {'':<42} {'before':>9} {'after':>9} {'change':>8}")
            for key in sorted(set(before["summary"]) | set(after["summary"])):
                old = before["summary"].get(key, {}).get(part)
                new = after["summary"].get(key, {}).get(part)
                change = f"{(new - old) / old * 100:+7.0f}%" if old and new is not None else ""
                self.stdout.write(f"  {key:<42} {_fmt(old):>9} {_fmt(new):>9} {change:>8}")


class _Client:
    """One kept-alive HTTPS/HTTP connection to the portal."""

    def __init__(self, base):
        parts = urllib.parse.urlsplit(base)
        self.host, self.secure = parts.netloc, parts.scheme == "https"
        self.connection = None

    def _connect(self):
        factory = http.client.HTTPSConnection if self.secure else http.client.HTTPConnection
        self.connection = factory(self.host, timeout=180)

    def request(self, method, url, access=None, body=None):
        headers = {"Accept": "application/json", "Accept-Encoding": "gzip", "Accept-Language": "de"}
        if access:
            headers["Authorization"] = f"Bearer {access}"
        if body is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(body).encode()
        for attempt in (0, 1):
            if self.connection is None:
                self._connect()
            started = time.perf_counter()
            try:
                self.connection.request(method, url, body=body, headers=headers)
                response = self.connection.getresponse()
                first_byte = time.perf_counter()
                raw = response.read()
            except (http.client.HTTPException, OSError):
                self.connection.close()
                self.connection = None
                if attempt:
                    raise
                continue
            done = time.perf_counter()
            data = gzip.decompress(raw) if response.getheader("Content-Encoding") == "gzip" else raw
            return response.status, data, {
                "ms": round((done - started) * 1000, 1),
                "ttfb_ms": round((first_byte - started) * 1000, 1),
                "wire_kb": round(len(raw) / 1024, 1),
                "kb": round(len(data) / 1024, 1),
            }
        raise CommandError(f"{url}: no answer")

    def json(self, url, access):
        status, data, _timing = self.request("GET", url, access)
        if status != 200:
            raise CommandError(f"{url}: HTTP {status}")
        return json.loads(data)

    def demo_login(self, token):
        status, data, _timing = self.request("POST", "/v1/demo/login/", body={"token": token, "language": "de"})
        if status != 200:
            raise CommandError(f"demo login refused (HTTP {status}) - token expired?")
        return json.loads(data)["access"]

    def demo_projects(self, access):
        answer = self.json("/v1/demo/", access)
        locations = answer.get("locations", []) if isinstance(answer, dict) else []
        return sorted({loc["project_id"] for loc in locations if loc.get("project_id")})

    def frontend_build(self):
        """The hash of the frontend bundle in index.html - which deploy was measured."""
        status, data, _timing = self.request("GET", "/")
        found = re.search(rb"/assets/index-([\w-]+)\.js", data) if status == 200 else None
        return found.group(1).decode() if found else None


def _demo_token():
    """AGENT_DEMO_TOKEN from the environment (django.env), else from .env."""
    from progeo.helper.basics import read_env_as_dict

    return os.environ.get("AGENT_DEMO_TOKEN") or read_env_as_dict(str(Path(settings.BASE_DIR) / ".env")).get(
        "AGENT_DEMO_TOKEN", ""
    )


def _iso(seconds):
    return datetime.fromtimestamp(seconds, UTC).isoformat().replace("+00:00", "Z")


def _window_query(window):
    start, end, step = window
    return urllib.parse.urlencode({"from": _iso(start), "to": _iso(end), "step": step})


def _status_requests(client, access, project):
    """(name, timing) of the requests the status page of `project` makes, in
    its order - the windows computed as the frontend does
    (login_warmup.history_window). Each is asked once."""

    def timed(url):
        status, data, timing = client.request("GET", url, access)
        return status, data, {"status": status, **timing}

    status, data, timing = timed(f"/v1/location/project/{project}/")
    yield "location", timing
    if status != 200:
        return
    pk = json.loads(data)["id"]
    status, data, timing = timed(f"/v1/location/{pk}/measurement-range/")
    yield "measurement-range", timing
    measured = json.loads(data) if status == 200 else None
    for name, url in (
        ("latest-measurement", f"/v1/location/{pk}/latest-measurement/"),
        ("alarm-clusters", f"/v1/alarm/clusters/?location={pk}&days={CLUSTER_DAYS}"),
        ("computed-clusters", f"/v1/alarm/computed-clusters/?location={pk}&days={COMPUTED_CLUSTER_DAYS}"),
        ("heatmap-latest", f"/v1/location/{pk}/heatmap/?latest=1"),
    ):
        yield name, timed(url)[2]
    now = time.time()
    recent = history_window({"first": _iso(now - (RECENT_DAYS + RECENT_LEAD_DAYS) * 86400), "last": _iso(now)})
    if recent:
        yield "heatmap-recent", timed(f"/v1/location/{pk}/heatmap/?{_window_query(recent)}")[2]
    full = history_window(measured)
    if full:
        yield "heatmap-history", timed(f"/v1/location/{pk}/heatmap/?{_window_query(full)}")[2]


def _median(values):
    values = [value for value in values if value is not None]
    return round(statistics.median(values), 1) if values else None


def _summary(result):
    """{metric: {"first": median of run 0, "repeat": median of the later runs}}."""
    groups = {}
    for row in result["api"]:
        for metric in ("ms", "wire_kb"):
            groups.setdefault(f"api {row['request']} {metric}", []).append((row["run"], row[metric]))
    for row in result["browser"]:
        for metric in ("plan_ms", "data_ms", "settled_ms", "requests", "duplicates", "kb"):
            if row.get(metric) is not None:
                groups.setdefault(f"browser {row['scenario']} {metric}", []).append((row["run"], row[metric]))
    return {
        key: {
            "first": _median([value for run, value in rows if run == 0]),
            "repeat": _median([value for run, value in rows if run > 0]),
        }
        for key, rows in sorted(groups.items())
    }


def _fmt(value):
    return "-" if value is None else f"{value:.0f}"
