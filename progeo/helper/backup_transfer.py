"""Daily copy of the database dumps to a backup server over SFTP.

The cron job daily.sh runs `manage.py transfer_backups` right after
`handle_all_dbs --command=dbbackup`. The newest dump of every database from
that run goes into ONE tar file, OpenPGP-encrypted by gpg on the way and
streamed straight onto the server - no local copy, the dumps are gzipped already:

    <BACKUP_REMOTE_PATH>/progeo-<YYYY-MM-DD-HHMMSS>.tar.gpg         tar of "<db>-<server>-<datetime>.psql.gz"
    <BACKUP_REMOTE_PATH>/progeo-<YYYY-MM-DD-HHMMSS>.tar.gpg.sha256  "sha256sum -c" format, of the .gpg

The bundle is encrypted (AES-256) for every public key in
BACKUP_REMOTE_GPG_KEY_FILE; only the private key - kept off this host and off
the backup server - can open it. Without a usable key nothing is sent.

It is uploaded as ".part" and renamed once complete, so a bundle with its
final name is always whole. The newest BACKUP_REMOTE_KEEP bundles stay on the
server; older ones and leftovers of broken runs are deleted.

The server's host key must be given (BACKUP_REMOTE_HOST_KEY) - an unknown or
changed key is refused, never learned. Login with the key file
BACKUP_REMOTE_KEY_FILE if it exists, else with BACKUP_REMOTE_PASSWORD.

Every run writes its result to LOG_DIR/backup_transfer.json; progeo/metrics.py
exports it for the BackupTransfer* alerts.

A second target, "staging" (STAGING_REMOTE_*, `transfer_backups --target staging`),
sends the same bundle to the staging server, encrypted for the staging
server's own key; there helper/backup_import.py unpacks it into BACKUP_DIR.
Its result goes to LOG_DIR/backup_transfer_staging.json, no alerts.
"""
import base64
import datetime
import hashlib
import json
import os
import posixpath
import re
import shutil
import subprocess
import tarfile
import tempfile
import threading
import time
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field

from django.conf import settings
from django.db import DEFAULT_DB_ALIAS

from progeo.helper.project_dbs import database_of_backup

DUMP_SUFFIXES = (".psql", ".psql.gz")
BUNDLE_PREFIX = "progeo-"
BUNDLE_SUFFIX = ".tar.gpg"
# ".tar": unencrypted bundles of before the encryption, pruned as they age out
BUNDLE_RE = re.compile(r"^progeo-\d{4}-\d{2}-\d{2}-\d{6}\.tar(\.gpg)?$")
PART_SUFFIX = ".part"
CHECKSUM_SUFFIX = ".sha256"
# Dumps of tonight's run only: the run starts at 23:53, yesterday's dumps are
# ~24h old by the time it ends. A database whose dump failed is reported
# ("stale"), not sent with an old dump.
RECENT_HOURS = 20
STATUS_FILE = "backup_transfer.json"
_DUMP_TIME_RE = re.compile(r"(\d{4}-\d{2}-\d{2}-\d{6})")
_CHUNK = 1024 * 1024
_TIMEOUT = 30


class TransferError(Exception):
    pass


@dataclass
class TransferResult:
    bundle: str = ""
    files: list = field(default_factory=list)
    bytes: int = 0
    sha256: str = ""
    recipients: list = field(default_factory=list)
    stale: list = field(default_factory=list)
    removed: list = field(default_factory=list)
    seconds: float = 0.0


# Target name -> prefix of its settings (<prefix>_HOST, _PORT, ...)
TARGETS = {"backup": "BACKUP_REMOTE", "staging": "STAGING_REMOTE"}


@dataclass(frozen=True)
class Target:
    """Where a bundle goes, read from the settings <prefix>_*."""
    name: str
    prefix: str
    host: str
    port: int
    user: str
    password: str
    key_file: str
    host_key: str
    path: str
    keep: int
    gpg_key_file: str

    @classmethod
    def of(cls, name="backup"):
        if name not in TARGETS:
            raise TransferError(f"Unknown target {name!r} - one of {', '.join(TARGETS)}")
        prefix = TARGETS[name]

        def value(key):
            return getattr(settings, f"{prefix}_{key}", "")

        return cls(name, prefix, value("HOST"), value("PORT") or 22, value("USER"), value("PASSWORD"),
                   value("KEY_FILE"), value("HOST_KEY"), value("PATH"), int(value("KEEP") or 0),
                   value("GPG_KEY_FILE"))


def is_enabled(target="backup"):
    return bool(getattr(settings, f"{TARGETS[target]}_HOST", ""))


def status_path(target="backup"):
    name = STATUS_FILE if target == "backup" else STATUS_FILE.replace(".json", f"_{target}.json")
    return os.path.join(getattr(settings, "LOG_DIR", settings.BASE_DIR), name)


# ---------------------------------------------------------------------------- selection

def dump_created_at(entry):
    """dbbackup's timestamp from the name ("<db>-<server>-2026-10-26-235301.psql.gz"),
    else the file's mtime."""
    match = _DUMP_TIME_RE.search(entry.name)
    if match:
        try:
            return datetime.datetime.strptime(match.group(1), "%Y-%m-%d-%H%M%S")
        except ValueError:
            pass
    return datetime.datetime.fromtimestamp(entry.stat().st_mtime)


def _newest_dumps(backup_dir):
    """{database: (created, path)} of the newest dump per database in backup_dir."""
    newest = {}
    if os.path.isdir(backup_dir):
        for entry in os.scandir(backup_dir):
            if not (entry.is_file() and entry.name.endswith(DUMP_SUFFIXES)):
                continue
            database = database_of_backup(entry.name)
            created = dump_created_at(entry)
            if database and (database not in newest or created > newest[database][0]):
                newest[database] = (created, entry.path)
    return newest


def latest_dumps(backup_dir, since, databases=None):
    """({database: path} of the newest dump per database created since `since`,
    sorted list of the databases whose newest dump is older - "stale").

    `databases`: the databases tonight's run backs up (handle_all_dbs). Given,
    only they count: one without a fresh dump - or without any - is stale,
    and the old dumps of a deleted database are neither sent nor reported as
    stale (see orphaned_dumps). None: every database with a dump counts."""
    newest = _newest_dumps(backup_dir)
    if databases is not None:
        wanted = set(databases)
        newest = {db: value for db, value in newest.items() if db in wanted}
    recent = {db: path for db, (created, path) in newest.items() if created >= since}
    expected = set(newest) if databases is None else set(databases)
    return dict(sorted(recent.items())), sorted(expected - set(recent))


def orphaned_dumps(backup_dir, databases):
    """Sorted databases that have dumps in backup_dir but are not in
    `databases` - deleted since. Their dumps stay (the last copy of that
    data); delete them by hand once no longer needed."""
    return sorted(set(_newest_dumps(backup_dir)) - set(databases))


def clean_old_dumps(backup_dir, databases, keep):
    """Delete all but the `keep` newest dumps of each of `databases` (one name
    or several - backup_dir is scanned once, it holds ~10 dumps of ~1000
    databases); returns the removed names. Replaces dbbackup's --clean, which
    picks a database's files by substring - project "2026" matched every dump
    of the year (default's too) and deleted all but the 10 newest."""
    if not os.path.isdir(backup_dir):
        return []
    wanted = {databases} if isinstance(databases, str) else set(databases)
    dumps = {}
    for entry in os.scandir(backup_dir):
        if entry.is_file() and entry.name.endswith(DUMP_SUFFIXES):
            database = database_of_backup(entry.name)
            if database in wanted:
                dumps.setdefault(database, []).append(entry)
    removed = []
    for entries in dumps.values():
        entries.sort(key=lambda entry: (dump_created_at(entry), entry.name), reverse=True)
        for entry in entries[keep:]:
            os.remove(entry.path)
            removed.append(entry.name)
    return removed


# ---------------------------------------------------------------------------- connection

def parse_host_key(value, setting="BACKUP_REMOTE_HOST_KEY"):
    """(key type, PKey) from an ssh-keyscan / known_hosts line
    ("[host]:port ssh-ed25519 AAAA...") or just "ssh-ed25519 AAAA..."."""
    import paramiko

    parts = value.split()
    for index, part in enumerate(parts[:-1]):
        if part.startswith(("ssh-", "ecdsa-", "sk-")):
            try:
                return part, paramiko.PKey.from_type_string(part, base64.b64decode(parts[index + 1]))
            except Exception as exc:  # binascii and paramiko errors alike
                raise TransferError(f"{setting} is not a valid {part} key: {exc}") from exc
    raise TransferError(f"{setting} needs the key type and key, e.g. \"ssh-ed25519 AAAA...\"")


def current_user():
    """"progeo (uid 1000)" - who this process runs as."""
    import getpass

    uid = getattr(os, "geteuid", lambda: None)()
    try:
        name = getpass.getuser()
    except (OSError, KeyError, ImportError):  # no name for the uid in the container (pwd entry missing)
        name = "?"
    return name if uid is None else f"{name} (uid {uid})"


def connect(target=None):
    """An open (SSHClient, SFTPClient) to the target's server (default: the backup server)."""
    import paramiko

    target = target or Target.of()
    host, port = target.host, target.port
    if not target.host_key:
        raise TransferError(
            f"{target.prefix}_HOST_KEY is empty - get it with: ssh-keyscan -p {port} -t ed25519 {host}"
        )
    key_type, host_key = parse_host_key(target.host_key, f"{target.prefix}_HOST_KEY")

    client = paramiko.SSHClient()
    client.get_host_keys().add(host if port == 22 else f"[{host}]:{port}", key_type, host_key)
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    credentials = {}
    key_file = target.key_file
    if key_file and os.path.isfile(key_file):
        try:
            credentials["pkey"] = paramiko.PKey.from_path(key_file)
        except PermissionError as exc:
            # The cron jobs run as root, celery and the web app as progeo (DOCKER_UID).
            raise TransferError(
                f"The key file {key_file} can't be read as {current_user()} - it must be readable "
                f"by the user that connects (celery: progeo = DOCKER_UID; cron: root)"
            ) from exc
        except (OSError, paramiko.SSHException) as exc:
            raise TransferError(f"The key file {key_file} can't be loaded: {exc}") from exc
    elif target.password:
        credentials["password"] = target.password
    else:
        raise TransferError(f"Neither the key file {key_file} nor {target.prefix}_PASSWORD is there")
    try:
        client.connect(
            host, port=port, username=target.user or None,
            look_for_keys=False, allow_agent=False,
            timeout=_TIMEOUT, banner_timeout=_TIMEOUT, auth_timeout=_TIMEOUT, **credentials,
        )
        return client, client.open_sftp()
    except Exception as exc:  # paramiko/socket errors alike - re-raised as TransferError
        client.close()
        raise TransferError(f"Connecting to {host}:{port} failed: {exc}") from exc


# ---------------------------------------------------------------------------- encryption

def _gpg(home, *args):
    executable = shutil.which("gpg")
    if not executable:
        raise TransferError("gpg is not installed - nothing is sent unencrypted")
    # --no-autostart: public keys only, no gpg-agent / keyboxd for the throwaway home
    return [executable, "--batch", "--no-tty", "--quiet", "--no-autostart", "--homedir", home, *args]


def _run_gpg(home, *args):
    try:
        done = subprocess.run(_gpg(home, *args), check=False, capture_output=True, timeout=_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise TransferError(f"gpg failed: {exc}") from exc
    if done.returncode:
        raise TransferError(f"gpg {args[0]} failed: {done.stderr.decode(errors='replace').strip()}")
    return done.stdout.decode(errors="replace")


def parse_keys(listing):
    """[(fingerprint, user id, usable for encryption)] from gpg --with-colons
    output; "sec" in it means a private key."""
    keys = []
    for line in listing.splitlines():
        fields = line.split(":")
        if fields[0] in ("pub", "sec"):
            # Uppercase "E": the key as a whole can encrypt - not expired, revoked or sign-only
            usable = fields[0] == "pub" and "E" in fields[11] and fields[1] not in ("e", "r", "d", "i")
            keys.append([fields[0], "", "", usable])
        elif keys and fields[0] == "fpr" and not keys[-1][1]:
            keys[-1][1] = fields[9]
        elif keys and fields[0] == "uid" and not keys[-1][2]:
            keys[-1][2] = fields[9]
    if any(kind == "sec" for kind, *_ in keys):
        raise TransferError("The *_GPG_KEY_FILE holds a PRIVATE key - export only the public key "
                            "(gpg --armor --export), the private key must not be on this host")
    return [(fingerprint, uid, usable) for _kind, fingerprint, uid, usable in keys]


@contextmanager
def gpg_keyring(key_file=None):
    """A throwaway GnuPG home holding only the public key(s) of key_file;
    yields (home, [(fingerprint, user id)] of the keys the bundle is encrypted for)."""
    key_file = key_file or settings.BACKUP_REMOTE_GPG_KEY_FILE
    if not os.path.isfile(key_file):
        raise TransferError(f"The public key {key_file} is missing - nothing is sent unencrypted")
    home = tempfile.mkdtemp(prefix="progeo-gpg-")
    try:
        # An existing common.conf keeps gpg >= 2.4.1 from switching a new home to keyboxd
        open(os.path.join(home, "common.conf"), "w").close()
        keys = parse_keys(_run_gpg(home, "--show-keys", "--with-colons", key_file))
        usable = [(fingerprint, uid) for fingerprint, uid, ok in keys if ok]
        if not usable:
            raise TransferError(f"No key in {key_file} can encrypt (expired, revoked or no encryption subkey?)")
        _run_gpg(home, "--import", key_file)
        yield home, usable
    finally:
        shutil.rmtree(home, ignore_errors=True)


def encrypt_tar(home, recipients, dumps, target):
    """Pipes the tar of `dumps` through gpg, encrypted for `recipients`
    ([(fingerprint, user id)]), into target.write - nothing on disk."""
    command = _gpg(home, "--trust-model", "always", "--cipher-algo", "AES256", "--compress-algo", "none",
                   *[arg for fingerprint, _uid in recipients for arg in ("--recipient", fingerprint)],
                   "--output", "-", "--encrypt")
    failure = []
    with tempfile.TemporaryFile() as stderr:  # a file: a full stderr pipe could block gpg
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=stderr)

        def feed():
            try:
                with tarfile.open(fileobj=process.stdin, mode="w|", bufsize=_CHUNK) as tar:
                    for path in dumps.values():
                        tar.add(path, arcname=os.path.basename(path), recursive=False)
            except Exception as exc:  # noqa: BLE001 - re-raised below, in the caller's thread
                failure.append(exc)
            finally:
                with suppress(OSError):
                    process.stdin.close()

        feeder = threading.Thread(target=feed, name="backup-tar", daemon=True)
        feeder.start()
        try:
            for chunk in iter(lambda: process.stdout.read(_CHUNK), b""):
                target.write(chunk)
        except BaseException:  # also KeyboardInterrupt: stop gpg - re-raised
            process.kill()  # unblocks the feeder
            raise
        finally:
            feeder.join()
            process.stdout.close()
            returncode = process.wait()
        if returncode:
            stderr.seek(0)
            raise TransferError(f"gpg --encrypt failed (exit {returncode}): {stderr.read().decode(errors='replace').strip()}")
    if failure:
        # gpg got a truncated tar and encrypted it happily - the ".part" stays and is pruned
        raise TransferError(f"Packing the dumps failed: {failure[0]}") from failure[0]


# ---------------------------------------------------------------------------- upload

class _HashingWriter:
    """File-like target for tarfile's stream mode: counts and hashes what it passes on."""

    def __init__(self, target):
        self.target = target
        self.size = 0
        self.sha256 = hashlib.sha256()

    def write(self, data):
        self.target.write(data)
        self.sha256.update(data)
        self.size += len(data)
        return len(data)


def _makedirs(sftp, path):
    current = "/" if path.startswith("/") else ""
    for part in [part for part in path.split("/") if part]:
        current = posixpath.join(current, part) if current else part
        try:
            sftp.stat(current)
        except OSError:
            sftp.mkdir(current)


def _rename(sftp, source, target):
    try:
        sftp.posix_rename(source, target)  # replaces an existing target
    except OSError:
        sftp.rename(source, target)


def upload_bundle(sftp, remote_dir, bundle, dumps, gpg_home, recipients):
    """Streams `dumps` ({database: path}) as encrypted tar to remote_dir/bundle
    via ".part", writes the ".sha256" next to it. Returns (bytes, sha256)."""
    final = posixpath.join(remote_dir, bundle)
    part = final + PART_SUFFIX
    with sftp.open(part, "wb", bufsize=_CHUNK) as remote:
        remote.set_pipelined(True)
        writer = _HashingWriter(remote)
        encrypt_tar(gpg_home, recipients, dumps, writer)
    remote_size = sftp.stat(part).st_size
    if remote_size != writer.size:
        raise TransferError(f"{part} has {remote_size} bytes on the server, {writer.size} were sent")
    digest = writer.sha256.hexdigest()
    with sftp.open(final + CHECKSUM_SUFFIX, "w") as checksum:
        checksum.write(f"{digest}  {bundle}\n")
    _rename(sftp, part, final)
    return writer.size, digest


def prune(sftp, remote_dir, keep, current):
    """Deletes all but the newest `keep` bundles (0 = keep all) with their
    checksums, and ".part" files of broken runs. Returns the deleted names."""
    names = set(sftp.listdir(remote_dir))
    bundles = sorted(name for name in names if BUNDLE_RE.match(name))
    doomed = bundles[:-keep] if keep > 0 else []
    doomed += [name for name in names
               if name.startswith(BUNDLE_PREFIX) and name.endswith(PART_SUFFIX) and name != current + PART_SUFFIX]
    removed = []
    for name in doomed:
        for victim in (name, name + CHECKSUM_SUFFIX):
            if victim in names:
                sftp.remove(posixpath.join(remote_dir, victim))
                removed.append(victim)
    return removed


# ---------------------------------------------------------------------------- run

def read_status(path=None):
    try:
        with open(path or status_path(), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {}


def _write_status(path, ok, result=None, error=""):
    status = read_status(path)
    now = time.time()
    status.update({"last_run": now, "last_run_ok": ok, "error": error})
    if ok:
        status.update({
            "last_success": now, "bundle": result.bundle, "files": len(result.files),
            "bytes": result.bytes, "sha256": result.sha256, "recipients": result.recipients,
            "stale": result.stale,
        })
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(status, handle, indent=2)
    os.replace(tmp, path)


def transfer_backups(backup_dir=None, now=None, connector=None, status_file=None, key_file=None, target="backup",
                     databases=None):
    """Bundles tonight's dumps encrypted onto the target's server (default:
    the backup server); raises TransferError (after recording it in the
    status file) when nothing or not all of it got there. `databases`: the
    existing databases, see latest_dumps."""
    backup_dir = backup_dir or settings.BACKUP_DIR
    # Local wall clock on purpose (Django sets the process TZ to TIME_ZONE): compared with the
    # dump names, which dbbackup stamps with datetime.now() too - an aware now would not compare.
    now = now or datetime.datetime.now()
    status_file = status_file or status_path(target)
    config = Target.of(target)
    connector = connector or (lambda: connect(config))
    started = time.monotonic()
    result = TransferResult(bundle=f"{BUNDLE_PREFIX}{now:%Y-%m-%d-%H%M%S}{BUNDLE_SUFFIX}")
    try:
        dumps, result.stale = latest_dumps(backup_dir, now - datetime.timedelta(hours=RECENT_HOURS), databases)
        if not dumps:
            raise TransferError(f"No dumps of the last {RECENT_HOURS}h in {backup_dir}")
        if DEFAULT_DB_ALIAS not in dumps:
            # Users, accounts, locations: the project dumps can't be used without
            # it - and sending such bundles would prune the last complete ones.
            raise TransferError(f"No dump of '{DEFAULT_DB_ALIAS}' of the last {RECENT_HOURS}h in {backup_dir} "
                                f"- nothing sent, the bundle could not be restored")
        result.files = [os.path.basename(path) for path in dumps.values()]
        remote_dir = config.path.rstrip("/") or "."
        with gpg_keyring(key_file or config.gpg_key_file) as (gpg_home, recipients):  # before connecting: no key, no transfer
            result.recipients = [f"{fingerprint} {uid}" for fingerprint, uid in recipients]
            client, sftp = connector()
            try:
                _makedirs(sftp, remote_dir)
                result.bytes, result.sha256 = upload_bundle(sftp, remote_dir, result.bundle, dumps,
                                                            gpg_home, recipients)
                result.removed = prune(sftp, remote_dir, config.keep, result.bundle)
            finally:
                sftp.close()
                client.close()
    except Exception as exc:  # status file first - re-raised as TransferError
        _write_status(status_file, False, error=str(exc))
        if isinstance(exc, TransferError):
            raise
        raise TransferError(f"{type(exc).__name__}: {exc}") from exc
    result.seconds = time.monotonic() - started
    _write_status(status_file, True, result)
    return result
