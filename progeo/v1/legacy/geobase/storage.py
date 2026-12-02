"""Where the GeobaseWEB endpoints keep their files: GEOBASE_DIR (default
media/geobase - only staff may fetch media there, see AuthenticatedMediaView)
holds one folder per site, laid out like the old PHP folder:

    <site>/files/<upload>              catch.php uploads (stabi: <site>/<upload>)
    <site>/files/smartex/s<time>.txt   Afvalzorg's DATA.TXT, moved there on arrival
    <site>/conf/                       what the PHP read but never wrote:
                                       config*.txt/.bat, email_*.txt (Afvalzorg),
                                       COM.BAT, DATES.TXT, ... (C2) - geobase_seed
"""

import os
import time
from pathlib import Path

from django.conf import settings

from progeo.v1.legacy.geobase.sites import SITES


def geobase_dir() -> Path:
    configured = getattr(settings, "GEOBASE_DIR", None)
    return Path(configured or os.path.join(settings.MEDIA_ROOT, "geobase"))


def site_dir(site: str) -> Path:
    return geobase_dir() / site


def conf_dir(site: str) -> Path:
    return site_dir(site) / "conf"


def upload_dir(site: str) -> Path:
    folder = SITES[site].upload_dir
    return site_dir(site) / folder if folder else site_dir(site)


def upload_relpath(site: str, name: str) -> str:
    """The path catch.php answered with ("Stored in: files/<name>")."""
    folder = SITES[site].upload_dir
    return f"{folder}/{name}" if folder else name


# Upper limits of a site's folder (catch.php stores nothing beyond them):
# the endpoints are open - a flood of uploads must not fill the disk. Real
# use, for scale: Afvalzorg ~4,600 files / 50 MB in 15 months, C2 ~3,800
# files in six years. Counted at most every USAGE_SECONDS (cache), each
# stored upload added on top.
USAGE_SECONDS = 5 * 60


def _usage_key(site: str) -> str:
    return f"geobase:usage:{site}"


def site_usage(site: str) -> tuple[int, int]:
    """(files, bytes) in the site's folder."""
    from django.core.cache import cache

    cached = cache.get(_usage_key(site))
    if cached is not None:
        return tuple(cached)
    files = size = 0
    root = site_dir(site)
    for path in root.rglob("*") if root.is_dir() else ():
        if path.is_file():
            files += 1
            size += path.stat().st_size
    cache.set(_usage_key(site), [files, size], USAGE_SECONDS)
    return files, size


def note_stored(site: str, size: int, new_file: bool):
    from django.core.cache import cache

    cached = cache.get(_usage_key(site))
    if cached is not None:
        cache.set(_usage_key(site), [cached[0] + int(new_file), cached[1] + size], USAGE_SECONDS)


def over_limit(site: str, size: int, new_file: bool) -> str:
    """"files" / "space" when storing `size` more bytes would pass the site's
    limit (GEOBASE_MAX_FILES, GEOBASE_MAX_MB), else ""."""
    files, used = site_usage(site)
    if new_file and files + 1 > settings.GEOBASE_MAX_FILES:
        return "files"
    if used + size > settings.GEOBASE_MAX_MB * 1024 * 1024:
        return "space"
    return ""


def write_atomic(path: Path, data: bytes):
    """Replace `path` in one step: a reader (exec_<st>.php mailing the zip,
    the import) never sees half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    with open(tmp, "wb") as handle:
        for chunk in data if not isinstance(data, bytes) else (data,):
            handle.write(chunk)
    os.replace(tmp, path)


def smartex_target(site: str, now: float | None = None) -> Path:
    """files/smartex/s<unix time>.txt - PHP overwrote an older file of the
    same second; here a second file gets "_1", "_2", ..."""
    folder = upload_dir(site) / "smartex"
    stamp = int(now if now is not None else time.time())
    target = folder / f"s{stamp}.txt"
    counter = 0
    while target.exists():
        counter += 1
        target = folder / f"s{stamp}_{counter}.txt"
    return target


def read_first_line(path: Path) -> str | None:
    """PHP's fgets($handle, 4096) of the first line (line end included),
    None when the file can't be opened; latin-1 keeps every byte."""
    try:
        with open(path, "rb") as handle:
            line = handle.readline(4095)
    except OSError:
        return None
    return line.decode("latin-1")


def recipients_from(path: Path) -> list[str]:
    """The addresses of a PHP address file: the first line, split at ";",
    trimmed (PHPMailer trimmed them), empty entries dropped."""
    line = read_first_line(path)
    if line is None:
        return []
    return [address.strip() for address in line.split(";") if address.strip()]
