"""The node server's side of the node sync (docs/specs/node_sync.md): this
server (PROGEO_CONFIG_IS_NODE_SERVER) registers once with its root server
(PROGEO_CONFIG_HAS_ROOT_SERVER) and from then on keeps the project data of its
account in step with it - run_sync, hourly (celery beat) and shortly after
every local change (helper/node_signals.py -> request_sync).

One run: read the local state, ask the root for its state, then
- take over what the root changed (a change on both sides: the root's stays),
- hand over what changed here (new and edited objects, deleted plans/points),
- drop what the root dropped (plans and points are deleted, a location or
  device is kept but no longer shared),
- send the measurements the root does not have yet.

The link (root address, the node's id and secret, the last run) is the
SystemConfig row "node_link"; the secret is stored encrypted
(helper/config_secrets.py)."""

import hashlib
import ipaddress
import os
import socket
import time
import traceback
from collections import Counter
from urllib.parse import urlsplit

import requests
from django.conf import settings
from django.db import DEFAULT_DB_ALIAS
from django.utils import timezone

from progeo.helper import config_secrets
from progeo.helper.basics import elog, ilog, wlog
from progeo.helper.node_objects import (
    KINDS,
    PLAN_FILE_MAX_BYTES,
    PROTOCOL_VERSION,
    ApplyError,
    SyncSpace,
    plan_file_path,
    store_plan_file,
)
from progeo.v1.models import Account, ProgeoLocation, ProgeoMeasurement, SystemConfig

DB = DEFAULT_DB_ALIAS
TAG = "[NODE]"

CONFIG_KEY = "node_link"
QUEUED_KEY = "progeo:node-sync:queued"
LOCK_KEY = "progeo:node-sync:running"
LOCK_SECONDS = 15 * 60
# Seconds a change waits for the ones following it (a save is rarely alone).
CHANGE_DELAY = 10
PUSH_CHUNK = 1000
MEASUREMENT_BATCH = 200
PROBLEMS_KEPT = 20
# ProgeoSyncObject.remote_hash of an object taken over incompletely (its
# Lageplan file is missing): never the root's hash, so the next run takes it again.
RETRY = "retry"
CONNECT_TIMEOUT, READ_TIMEOUT = 10, 120

MEASUREMENT_FIELDS = (
    "project_id", "is_watching", "archived", "humidity", "temperature", "battery", "resistance_idc", "battery_v",
    "eigenpotenzial", "wirkpotenzial", "raw_data",
)


class LinkError(Exception):
    """Why the node cannot register / sync: `code` for the frontend."""

    def __init__(self, code, reason, status=400):
        super().__init__(reason)
        self.code = code
        self.reason = reason
        self.status = status


class RootError(LinkError):
    """The root server refused a request or was not reachable."""


# ---------------------------------------------------------------------------- the link

def is_node_server() -> bool:
    return bool(getattr(settings, "PROGEO_CONFIG_IS_NODE_SERVER", False))


def root_base_url() -> str:
    """PROGEO_CONFIG_HAS_ROOT_SERVER as a base URL. Without a scheme: https -
    plain http only for an IP address or "localhost" (a root in the own
    network, no certificate possible)."""
    raw = (getattr(settings, "PROGEO_CONFIG_HAS_ROOT_SERVER", "") or "").strip().rstrip("/")
    if not raw or "://" in raw:
        return raw
    host = urlsplit(f"//{raw}").hostname or ""
    try:
        ipaddress.ip_address(host)
        local = True
    except ValueError:
        local = host == "localhost"
    return f"{'http' if local else 'https'}://{raw}"


def root_host() -> str:
    return urlsplit(root_base_url()).netloc


_link_cache = {"at": 0.0, "linked": False}
_LINK_CACHE_SECONDS = 30


def load_link():
    """The stored link ({"root_url", "node", "secret", "account_id", ...}), None while not registered."""
    row = SystemConfig.objects.using(DB).filter(key=CONFIG_KEY).first()
    value = row.value if row is not None and isinstance(row.value, dict) else None
    return value if value and value.get("node") and value.get("secret") else None


def save_link(values: dict) -> dict:
    values = {**values, "secret": config_secrets.encrypt(values.get("secret"))}
    SystemConfig.objects.using(DB).update_or_create(key=CONFIG_KEY, defaults={"value": values})
    _link_cache["at"] = 0.0
    return values


def is_linked() -> bool:
    """Is this node registered with its root? Asked on every change of a
    shared model - remembered for a moment."""
    now = time.monotonic()
    if now - _link_cache["at"] > _LINK_CACHE_SECONDS or _link_cache["at"] == 0.0:
        try:
            _link_cache["linked"] = load_link() is not None
        except Exception as exc:  # noqa: BLE001 - database not ready: not linked, asked again next time
            wlog(f"link not readable: {exc!r}", tag=TAG)
            return False
        _link_cache["at"] = now
    return _link_cache["linked"]


def forget_link_cache():
    """Read the link again on its next use (tests)."""
    _link_cache["at"] = 0.0


def status() -> dict:
    """What the setup page shows (GET /v1/node/link/)."""
    link = load_link() if is_node_server() else None
    locations = ProgeoLocation.objects.using(DB).count()
    return {
        "is_node_server": is_node_server(),
        "root_server": root_host(),
        "linked": link is not None,
        # A node that already has projects cannot register: they would collide
        # with what the root holds for the new account.
        "can_register": is_node_server() and bool(root_base_url()) and link is None and locations == 0,
        "locations": locations,
        "account_name": link.get("account_name") if link else None,
        "registered_at": link.get("registered_at") if link else None,
        "last_sync": link.get("last_sync") if link else None,
    }


# ---------------------------------------------------------------------------- the root's API

class RootClient:
    """The root server's node endpoints (v1/viewsets/node_viewset.py)."""

    def __init__(self, base_url, node="", secret=""):
        self.base_url = base_url.rstrip("/")
        self.headers = {"Authorization": f"Node {node}:{secret}"} if node else {}

    def _call(self, method, path, **kwargs):
        try:
            # No redirects: the credentials go to the configured root only.
            response = requests.request(
                method, f"{self.base_url}/v1/node/{path}", headers=self.headers,
                timeout=(CONNECT_TIMEOUT, READ_TIMEOUT), allow_redirects=False, **kwargs,
            )
        except requests.RequestException as exc:
            raise RootError("root_unreachable", f"The root server is not reachable ({type(exc).__name__}).", 502) from None
        if response.status_code >= 300:
            try:
                body = response.json()
            except ValueError:
                body = {}
            body = body if isinstance(body, dict) else {}
            code = body.get("code") or ("unauthorized" if response.status_code in (401, 403) else f"http_{response.status_code}")
            reason = body.get("reason") or body.get("detail") or f"The root server answered HTTP {response.status_code}."
            raise RootError(code, str(reason), 502)
        return response

    def _json(self, method, path, **kwargs) -> dict:
        try:
            body = self._call(method, path, **kwargs).json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise RootError("root_answer", "The root server's answer was not understood.", 502)
        return body

    def register(self, token, account_name, info):
        return self._json("POST", "register/", json={
            "version": PROTOCOL_VERSION, "token": token, "account_name": account_name, "info": info,
        })

    def snapshot(self, revision=None):
        return self._json("GET", "sync/", params={"revision": revision} if revision else None)

    def push(self, objects):
        return self._json("POST", "sync/push/", json={"version": PROTOCOL_VERSION, "objects": objects})

    def measurements(self, items):
        return self._json("POST", "sync/measurements/", json={"version": PROTOCOL_VERSION, "measurements": items})

    def download(self, uid) -> bytes:
        response = self._call("GET", f"sync/file/{uid}/", stream=True)
        chunks, size = [], 0
        for chunk in response.iter_content(1024 * 1024):
            size += len(chunk)
            if size > PLAN_FILE_MAX_BYTES:
                raise RootError("too_large", "The Lageplan file is too large.", 502)
            chunks.append(chunk)
        return b"".join(chunks)

    def upload(self, uid, path, ext):
        with open(path, "rb") as handle:
            return self._json("POST", f"sync/file/{uid}/", data={"ext": ext}, files={"file": (f"plan{ext}", handle)})


def _client(link) -> RootClient:
    try:
        secret = config_secrets.decrypt(link.get("secret"))
    except config_secrets.Unreadable:
        raise LinkError("secret_unreadable", "The stored node secret cannot be decrypted (key changed?).") from None
    return RootClient(link.get("root_url") or root_base_url(), link["node"], secret)


# ---------------------------------------------------------------------------- registration

def register(token, account_name) -> dict:
    """Register this node with its root: the root creates the account
    `account_name`, the node keeps the credentials it gets. Returns status()."""
    token = token.strip() if isinstance(token, str) else ""
    account_name = account_name.strip() if isinstance(account_name, str) else ""
    if not is_node_server():
        raise LinkError("not_node", "This server is not a node server (PROGEO_CONFIG_IS_NODE_SERVER).")
    base_url = root_base_url()
    if not base_url:
        raise LinkError("no_root", "No root server is configured (PROGEO_CONFIG_HAS_ROOT_SERVER).")
    if load_link() is not None:
        raise LinkError("already_linked", "This node is already registered with its root server.")
    if ProgeoLocation.objects.using(DB).exists():
        raise LinkError("has_projects", "This node already has projects - only an empty node can register.")
    if not token:
        raise LinkError("token_missing", "The registration token is missing.")
    if not account_name:
        raise LinkError("account_name_missing", "An account name is needed.")

    # Before the root is asked: the token is spent once it answers.
    account = _local_account(account_name)
    answer = RootClient(base_url).register(token, account_name, {"hostname": socket.gethostname()})
    node, secret = answer.get("node"), answer.get("secret")
    if not node or not secret:
        raise RootError("root_answer", "The root server's answer was not understood.", 502)
    name = (answer.get("account") or {}).get("name") or account_name
    save_link({
        "root_url": base_url,
        "node": node,
        "secret": secret,
        "account_id": account.pk,
        "account_name": name,
        "registered_at": timezone.now().isoformat(timespec="seconds"),
    })
    ilog(f"registered with the root server {root_host()} - account {name!r}, local account {account.pk}", tag=TAG)
    return status()


def _local_account(name):
    """The account the shared locations belong to here: the controller's
    (CONTROLLER_DEFAULT_ACCOUNT), else the default account, else a new one."""
    from progeo.helper.account_db import default_account
    from progeo.v1.creator import create_account_safe

    controller = (os.getenv("CONTROLLER_DEFAULT_ACCOUNT") or "").strip()
    if controller:
        accounts = list(Account.objects.using(DB).filter(name=controller)[:2])
        if len(accounts) == 1:
            return accounts[0]
    account = default_account()
    if account is None:
        account, _created = create_account_safe(name=name)
    if account is None:
        raise LinkError("no_account", "No local account could be created for the shared projects.", 500)
    return account


# ---------------------------------------------------------------------------- when to run

def request_sync(delay=CHANGE_DELAY):
    """Something shared changed here: run the sync in a moment (celery). One
    queued run covers every change until it starts; without a broker the
    hourly run hands the change over."""
    from django.core.cache import cache

    if not is_node_server() or not is_linked():
        return False
    try:
        if not cache.add(QUEUED_KEY, 1, timeout=delay + 60):
            return False
        from progeo.tasks import node_sync

        node_sync.apply_async(kwargs={"trigger": "change"}, countdown=delay, retry=False)
        return True
    except Exception as exc:  # noqa: BLE001 - cache or broker down: the hourly run catches up
        wlog(f"sync not queued ({exc!r}) - the hourly run hands the change over", tag=TAG)
        return False


def run_sync(trigger="manual") -> dict:
    """One sync run (see the module text). Never raises: the result says what
    happened and is kept for the setup page (link["last_sync"])."""
    from django.core.cache import cache

    if not is_node_server():
        return {"ok": False, "skipped": "not a node server"}
    link = load_link()
    if link is None:
        return {"ok": False, "skipped": "not registered"}
    try:
        cache.delete(QUEUED_KEY)  # changes from now on queue a run of their own
        locked = cache.add(LOCK_KEY, 1, timeout=LOCK_SECONDS)
    except Exception as exc:  # noqa: BLE001 - no cache: run unlocked rather than not at all
        wlog(f"sync lock not available: {exc!r}", tag=TAG)
        locked = None
    if locked is False:
        if trigger == "change":
            # The running one may have read the state before this change.
            request_sync(delay=60)
        return {"ok": False, "skipped": "another run is in progress"}
    try:
        result = _Run(link).run()
    except LinkError as exc:
        result = {"ok": False, "code": exc.code, "error": exc.reason}
    except Exception as exc:  # noqa: BLE001 - reported on the setup page, the next run tries again
        elog(f"sync failed: {exc!r}\n{traceback.format_exc()}", tag=TAG)
        result = {"ok": False, "code": "error", "error": f"{type(exc).__name__}: {exc}"[:300]}
    finally:
        if locked:
            try:
                cache.delete(LOCK_KEY)
            except Exception as exc:  # noqa: BLE001 - the lock expires by itself
                wlog(f"sync lock not released: {exc!r}", tag=TAG)
    _remember(result, trigger)
    return result


def _remember(result, trigger):
    link = load_link()
    if link is None:
        return
    link["last_sync"] = {
        **{key: value for key, value in result.items() if key != "revision"},
        "at": timezone.now().isoformat(timespec="seconds"),
        "trigger": trigger,
    }
    if "revision" in result:
        link["revision"] = result["revision"]
    save_link(link)
    if result.get("ok"):
        ilog(f"sync ({trigger}): {link['last_sync']}", tag=TAG)
    else:
        wlog(f"sync ({trigger}) failed: {result.get('code')} {result.get('error')}", tag=TAG)


# ---------------------------------------------------------------------------- one run

class _Run:
    def __init__(self, link):
        self.link = link
        self.client = _client(link)
        self.stats = Counter()
        self.problems = []
        self.changed_here = False
        account = Account.objects.using(DB).filter(pk=link.get("account_id")).first()
        if account is None:
            raise LinkError("account_missing", "The local account of the shared projects no longer exists.")
        self.space = SyncSpace(account)

    def run(self) -> dict:
        space = self.space.collect()
        answer = self.client.snapshot(self.link.get("revision"))
        if answer.get("changed") is False and self._needs_root_state():
            answer = self.client.snapshot()
        revision = answer.get("revision")
        remote = self._remote_states(answer)

        take, give, drop_here, drop_there, stale = self._decide(remote)
        for key in take:
            self._take(key, *remote[key])
        # The revision kept is the snapshot's, never the one after the push:
        # that one could cover a change the root made in between, unseen here.
        self._hand_over(give, drop_there)
        for key in sorted(drop_here, key=lambda key: -KINDS.index(key[0])):
            self._drop_here(key)
        for key in stale:
            space.delete(*key)
        space.flush_rows()
        self._send_measurements()
        space.flush_rows()
        if self.changed_here:
            from progeo.helper.cacher import forget_location_answers

            forget_location_answers()
        return {
            "ok": True,
            # After a problem the next run asks for everything again.
            "revision": None if self.problems else revision,
            "pulled": self.stats["pulled"],
            "pushed": self.stats["pushed"],
            "conflicts": self.stats["conflicts"],
            "removed": self.stats["removed"],
            "measurements": self.stats["measurements"],
            "problems": self.problems[:PROBLEMS_KEPT],
        }

    # ------------------------------------------------------------------ comparing

    def _needs_root_state(self) -> bool:
        """The root says "nothing new" - enough unless an object must be taken
        from it again (taken incompletely last time, or missing here)."""
        return any(
            row.remote_hash and (row.remote_hash == RETRY or key not in self.space.entries)
            for key, row in self.space.rows.items()
            if not row.meta.get("detached")
        )

    def _remote_states(self, answer) -> dict:
        """{(kind, uid): (hash, data)} of the root's objects. Unchanged since
        the last run: what the rows remember (no data needed then)."""
        if answer.get("changed") is False:
            return {
                key: (row.remote_hash, None)
                for key, row in self.space.rows.items()
                if row.remote_hash and not row.meta.get("detached")
            }
        objects = answer.get("objects")
        if not isinstance(objects, list):
            raise RootError("root_answer", "The root server's answer was not understood.", 502)
        return {
            (item.get("kind"), item.get("uid")): (item.get("hash"), item.get("data"))
            for item in objects
            if isinstance(item, dict) and item.get("kind") in KINDS
        }

    def _decide(self, remote):
        """What to do with every object, parents first: (take from the root,
        hand to the root, drop here, delete on the root, rows to forget)."""
        space = self.space
        take, give, drop_here, drop_there, stale = [], [], [], [], []
        dropped_locations = set()
        present_locations = {entry.obj.pk for entry in space.entries.values() if entry.kind == "location"}
        keys = set(space.entries) | set(remote) | set(space.rows)
        for key in sorted(keys, key=lambda key: (KINDS.index(key[0]), key[1])):
            kind = key[0]
            row, entry, theirs = space.rows.get(key), space.entries.get(key), remote.get(key)
            if row is not None and row.meta.get("detached"):
                continue
            if entry is not None and kind != "location" and entry.payload.get("location") in dropped_locations:
                continue  # stays with its location, which is no longer shared
            known = row.remote_hash if row is not None else None
            if entry is not None and theirs is not None:
                if theirs[0] != known:
                    take.append(key)  # the root changed it - its state stays, also over a change here
                elif entry.hash != row.local_hash:
                    give.append(key)
            elif entry is not None:
                if known is None:
                    give.append(key)  # new here
                else:
                    drop_here.append(key)  # the root dropped it
                    if kind == "location":
                        dropped_locations.add(key[1])
            elif theirs is not None:
                # Gone with its location (deleted here, coming back from the root): comes back too.
                with_location = row is not None and row.location_id not in present_locations
                if known is None or kind in ("location", "device") or with_location:
                    take.append(key)  # new on the root - or deleted here, which only the root may
                else:
                    drop_there.append(key)  # a plan / point deleted here
            else:
                stale.append(key)
        return take, give, drop_here, drop_there, stale

    # ------------------------------------------------------------------ root -> node

    def _take(self, key, their_hash, data, conflict=False):
        """Make the object here what the root says. False if that failed."""
        kind, uid = key
        try:
            entry = self.space.apply(kind, uid, data)
        except ApplyError as exc:
            self._problem(key, exc.code, str(exc))
            return False
        complete = kind != "lageplan" or self._fetch_file(entry, data)
        entry = self.space.entries[key]
        entry.row.remote_hash = their_hash if complete else RETRY
        entry.row.local_hash = entry.hash
        self.space.touch(entry.row)
        self.changed_here = True
        self.stats["conflicts" if conflict else "pulled"] += 1
        return True

    def _fetch_file(self, entry, data) -> bool:
        wanted = data.get("file") if isinstance(data, dict) else None
        if not isinstance(wanted, dict) or not wanted.get("sha256"):
            return True
        if (entry.payload.get("file") or {}).get("sha256") == wanted["sha256"]:
            return True
        try:
            content = self.client.download(entry.uid)
            if hashlib.sha256(content).hexdigest() != wanted["sha256"]:
                raise RootError("file_mismatch", "The downloaded Lageplan file does not match its hash.", 502)
            store_plan_file(entry.obj, entry.db, content, wanted.get("ext"))
            self.space.refresh("lageplan", entry.uid)
            return True
        except (LinkError, ApplyError, OSError) as exc:
            self._problem((entry.kind, entry.uid), getattr(exc, "code", "file"), f"Lageplan file not fetched: {exc}")
            return False

    def _drop_here(self, key):
        kind, uid = key
        if kind in ("location", "device"):
            # Noted first: detached, it is no longer among the entries (its name).
            self._problem(key, "detached", "The root server no longer has it - kept here, no longer shared.")
            self.space.detach(kind, uid)
            self.stats["detached"] += 1
        else:
            self.space.delete(kind, uid)
            self.changed_here = True
        self.stats["removed"] += 1

    # ------------------------------------------------------------------ node -> root

    def _hand_over(self, give, drop_there):
        """Push the changed objects and the deletions."""
        space = self.space
        objects = [
            {"kind": key[0], "uid": key[1], "base": space.rows[key].remote_hash, "data": space.entries[key].payload}
            for key in give
        ] + [
            {"kind": key[0], "uid": key[1], "base": space.rows[key].remote_hash, "deleted": True}
            for key in sorted(drop_there, key=lambda key: -KINDS.index(key[0]))
        ]
        for start in range(0, len(objects), PUSH_CHUNK):
            answer = self.client.push(objects[start:start + PUSH_CHUNK])
            for result in answer.get("results") or []:
                if isinstance(result, dict):
                    self._pushed((result.get("kind"), result.get("uid")), result)
            space.flush_rows()

    def _pushed(self, key, result):
        space = self.space
        row, entry, state = space.rows.get(key), space.entries.get(key), result.get("status")
        if row is None:
            return
        if state == "applied" and entry is not None:
            row.remote_hash = result.get("hash")
            if isinstance(result.get("data"), dict):
                # The root stored something else (a project number of its own).
                try:
                    entry = space.apply(key[0], key[1], result["data"])
                    self.changed_here = True
                except ApplyError as exc:
                    self._problem(key, exc.code, str(exc))
            row.local_hash = entry.hash
            if result.get("needs_file") and not self._send_file(entry, row):
                row.local_hash = None  # handed over again with the next run
            space.touch(row)
            self.stats["pushed"] += 1
        elif state == "conflict" and isinstance(result.get("data"), dict):
            self._take(key, result.get("hash"), result["data"], conflict=True)
        elif state in ("deleted", "gone") and entry is None:
            space.delete(*key)
            self.stats["pushed"] += 1
        elif state == "gone":
            self._drop_here(key)
        elif state == "refused":
            self._problem(key, result.get("code") or "refused", result.get("reason") or "refused by the root server")

    def _send_file(self, entry, row) -> bool:
        path = plan_file_path(entry.obj)
        if not path:
            return True
        try:
            answer = self.client.upload(entry.uid, path, os.path.splitext(path)[1].lower())
        except (LinkError, OSError) as exc:
            self._problem((entry.kind, entry.uid), getattr(exc, "code", "file"), f"Lageplan file not sent: {exc}")
            return False
        row.remote_hash = answer.get("hash") or row.remote_hash
        return True

    def _send_measurements(self):
        """Every measurement of a shared device the root does not have yet,
        oldest first; each device remembers how far it got."""
        for key, entry in sorted(self.space.entries.items()):
            if entry.kind != "device" or not entry.row.remote_hash:
                continue  # the root does not know the device (yet / refused)
            row = entry.row
            cursor = int(row.meta.get("measurement_cursor") or 0)
            while True:
                batch = list(
                    ProgeoMeasurement.objects.using(entry.db)
                    .filter(device_id=entry.obj.pk, pk__gt=cursor).order_by("pk")[:MEASUREMENT_BATCH]
                )
                if not batch:
                    break
                answer = self.client.measurements([_measurement_payload(item, entry.uid) for item in batch])
                states = Counter(
                    result.get("status") for result in answer.get("results") or [] if isinstance(result, dict)
                )
                if states["unknown_device"]:
                    self._problem(key, "unknown_device", "The root server does not know the device - measurements kept.")
                    break
                if states["invalid"]:
                    self._problem(key, "invalid", f"{states['invalid']} measurement(s) refused by the root server.")
                cursor = batch[-1].pk
                row.meta = {**row.meta, "measurement_cursor": cursor}
                self.space.touch(row)
                self.space.flush_rows()
                self.stats["measurements"] += states["stored"]

    def _problem(self, key, code, reason):
        entry = self.space.entries.get(key)
        self.problems.append({"kind": key[0], "uid": key[1], "name": _label(entry), "code": code, "reason": reason})
        wlog(f"{key[0]} {key[1]}: {code} - {reason}", tag=TAG)


def _label(entry) -> str:
    """What staff know the object by."""
    if entry is None:
        return ""
    obj = entry.obj
    if entry.kind == "location":
        return " ".join(str(part) for part in (obj.project_id, obj.name) if part)
    if entry.kind == "device":
        return obj.display_name
    if entry.kind == "lageplan":
        return obj.name or ""
    return f"#{obj.sensor_order}"


def _measurement_payload(measurement, device_uid) -> dict:
    payload = {name: getattr(measurement, name) for name in MEASUREMENT_FIELDS}
    payload.update(
        id=measurement.pk,
        device=device_uid,
        last_fetched=measurement.last_fetched.isoformat() if measurement.last_fetched else None,
        last_updated=measurement.last_updated.isoformat() if measurement.last_updated else None,
    )
    return payload
