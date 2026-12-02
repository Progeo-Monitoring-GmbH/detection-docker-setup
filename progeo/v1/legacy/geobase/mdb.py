"""Reading the geologger's database (database_<date>_<time>.zip: one MS
Access .mdb, Jet 3) with mdbtools' mdb-export (Alpine: mdbtools-utils,
docker/backend/Dockerfile). One measuring cycle per file:

    Projekt     BVName, BVNamekurz ("Hollandse Brug"), Ort, ...
    Koordges    one row per electrode: Abschnitt, Busleitung, Abgriff,
                XKoord, YKoord, ZKoord (RD coordinates), Status, ...
    Stempel     one row per measuring run: Stempel (time), Job (1 = coupling
                "Ankopplung", 2 = leak test "Dichtheit"), Abschnitt,
                Messspannung, Referenzpunkt, GE__1.., SignalU, SignalI
    Messdaten   the values of the runs: Stempel, Abschnitt, Busleitung,
                Anschluß (= Abgriff), Mit, Ohne (V), Differenz, Job
    KoordZusatz the plan's extra drawing (outlines, north arrow, counter
                electrodes) - see lageplan.py; optional
"""

import csv
import io
import shutil
import subprocess
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path

TABLES = ("Projekt", "Koordges", "Stempel", "Messdaten", "KoordZusatz")
# Tables not every database has: missing = no rows.
OPTIONAL_TABLES = ("KoordZusatz",)
DATETIME_FORMAT = "%Y-%m-%d %H:%M:%S"
# A cycle's database is ~5 MB; refuse what is clearly something else.
MAX_MDB_SIZE = 200 * 1024 * 1024
EXPORT_TIMEOUT = 120


class MdbError(Exception):
    pass


def mdb_export_available() -> bool:
    return shutil.which("mdb-export") is not None


def parse_export(text: str) -> list[dict]:
    """mdb-export's CSV (header line, quoted strings) as dicts."""
    return list(csv.DictReader(io.StringIO(text)))


def export_table(mdb_path: Path, table: str) -> list[dict]:
    try:
        result = subprocess.run(
            ["mdb-export", "-T", DATETIME_FORMAT, str(mdb_path), table],
            capture_output=True, timeout=EXPORT_TIMEOUT, check=False,
        )
    except FileNotFoundError as error:
        raise MdbError("mdb-export is not installed (apk add mdbtools-utils)") from error
    except subprocess.TimeoutExpired as error:
        raise MdbError(f"mdb-export {table}: timeout") from error
    if result.returncode != 0:
        raise MdbError(f"mdb-export {table}: {result.stderr.decode('utf-8', 'replace').strip()[:300]}")
    # Jet 3 text is Windows-1252; mdbtools converts it to UTF-8.
    return parse_export(result.stdout.decode("utf-8", "replace"))


def read_zip(zip_path: Path, tables=TABLES) -> dict[str, list[dict]]:
    """The tables of the .mdb inside a database zip."""
    try:
        archive = zipfile.ZipFile(zip_path)
    except (zipfile.BadZipFile, OSError) as error:
        raise MdbError(f"{zip_path.name}: not a zip ({error})") from error
    with archive:
        members = [info for info in archive.infolist() if info.filename.lower().endswith(".mdb")]
        if len(members) != 1:
            raise MdbError(f"{zip_path.name}: {len(members)} .mdb files inside, expected 1")
        member = members[0]
        if member.file_size > MAX_MDB_SIZE:
            raise MdbError(f"{zip_path.name}: {member.filename} too large ({member.file_size} bytes)")
        with tempfile.TemporaryDirectory(prefix="geobase-") as tmp:
            # Never the member's own path (zip slip): a fixed name.
            mdb_path = Path(tmp) / "database.mdb"
            with archive.open(member) as source, open(mdb_path, "wb") as target:
                shutil.copyfileobj(source, target)
            return {table: _export(mdb_path, table) for table in tables}


def _export(mdb_path: Path, table: str) -> list[dict]:
    try:
        return export_table(mdb_path, table)
    except MdbError:
        if table in OPTIONAL_TABLES:
            return []
        raise


def to_float(value) -> float | None:
    try:
        return float(str(value).strip().replace(",", "."))
    except (TypeError, ValueError):
        return None


def to_int(value) -> int | None:
    number = to_float(value)
    return int(number) if number is not None and number.is_integer() else None


def to_datetime(value) -> datetime | None:
    text = str(value or "").strip()
    for fmt in (DATETIME_FORMAT, "%m/%d/%y %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            continue
    return None
