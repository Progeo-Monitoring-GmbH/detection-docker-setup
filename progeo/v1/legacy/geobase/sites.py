"""The GeobaseWEB folders of the old www.progeo.com hosting: what each
catch.php accepted and the stations behind them.

Derived from the PHP scripts and checked against their recorded behaviour
(progeo/tests/fixtures/geobase/geobase_oracle.json, test_geobase_endpoints.py).

project_id: the ProgeoLocation the station's data is imported into. None =
not mapped yet - uploads are still stored and logged (GeobaseEvent), only
the import into measurements waits (it can be replayed later:
`manage.py geobase_import`).

Only the uploads the portal uses are kept (Site.keep): the stations also
send the SVG plans and HTML reports of the old customer pages - accepted
and answered as before, but not stored.
"""

import re
from dataclasses import dataclass, field

# catch.php of Afvalzorg (and krefeld, plus application/arj) let these
# client-sent types through - compared exactly, as PHP did.
_BASE_TYPES = (
    "text/plain",
    "text/csv",
    "text/html",
    "application/xhtml+xml",
    "image/svg+xml",
)


@dataclass(frozen=True)
class Station:
    code: str
    name: str
    project_id: int | None = None
    # exec_<code>.php: subject and the file with the recipients (";"-separated).
    exec_subject: str = ""
    exec_recipients_file: str = ""


@dataclass(frozen=True)
class Site:
    name: str
    upload_types: tuple[str, ...]
    # Uploads must be smaller than this (PHP: size < limit).
    max_size: int
    # Folder the uploads go to, relative to the site ("" = the site itself).
    upload_dir: str = "files"
    # DATA.TXT (smartex) is moved to files/smartex/s<time>.txt.
    smartex_copy: bool = False
    stations: dict[str, Station] = field(default_factory=dict)
    # Names of the uploads that are stored (regex, whole name; "" = none).
    keep: str = ""

    def keeps(self, name: str) -> bool:
        return bool(self.keep) and re.fullmatch(self.keep, name) is not None


# C2's daily run files: "26K303F8.tmd" / ".tld" (see SITES["C2"]).
C2_RUN_FILE_PATTERN = r"\d{2}[A-L]\d{2}[0-9A-F]{3}\.(?:tmd|tld)"

GEOLOGGER_AFVALZORG = {
    "hol": Station(
        code="hol", name="Hollandse Brug",
        project_id=4403,
        exec_subject="New database Hollandse Brug", exec_recipients_file="email_hol_mod.txt",
    ),
    "sch": Station(
        code="sch", name="Schoteroog",
        project_id=4404,
        exec_subject="New database Schoteroog", exec_recipients_file="email_sch_mod.txt",
    ),
    "nau": Station(
        code="nau", name="Nauerna",
        project_id=4405,
        exec_subject="New database Nauerna", exec_recipients_file="email_nau.txt",
    ),
    # The smartex of Nauerna: DATA.TXT uploads (Feb - Aug 2025) - no station
    # scripts of its own.
    "smx": Station(code="smx", name="smartex Nauerna", project_id=4000),
}
# The stations with live/ack/exec scripts (files/<script>_<code>.php).
GEOLOGGER_SCRIPT_STATIONS = ("hol", "sch", "nau")

SITES = {
    "Afvalzorg": Site(
        name="Afvalzorg",
        upload_types=(*_BASE_TYPES, "application/zip", "application/octet-stream"),
        max_size=2_500_000,
        smartex_copy=True,
        stations=GEOLOGGER_AFVALZORG,
        # exec_<st>.php mails the database lname_<st>.txt names.
        keep=r"lname_[a-z]+\.txt|database_\d{8}_\d{6}\.zip|DATA\.TXT",
    ),
    "krefeld": Site(
        name="krefeld",
        upload_types=(*_BASE_TYPES, "application/zip", "application/arj", "application/octet-stream"),
        max_size=25_000_000,
        stations={"kre": Station(project_id=4400,code="kre", name="Spaenehalle IMR, Krefeld")},
        keep=r"TAB\.HTM",
    ),
    "stabi": Site(
        name="stabi",
        upload_types=(*_BASE_TYPES, "application/octet-stream"),
        max_size=1_500_000,
        upload_dir=""
    ),
    # A geologger (4 sections MEA_11..14, 4 bus lines x 40 electrodes each)
    # that took over the stabi folder's scripts in 2020 - catch.php and
    # catchc.php are stabi's catch.php, unchanged. Every day it sends its
    # runs: <name>.tmd (the values, TMD rows) and now and then <name>.tld
    # (the runs, Stempel rows) - the name is YY, month A-L, DD and the
    # minute of the day in hex ("26K303F8" = 30.11.2026 16:56). Its .ack
    # (a DOS directory listing of the logger) and lfname.txt are answered,
    # not kept. No electrode coordinates exist: no Lageplan.
    "C2": Site(
        name="C2",
        upload_types=(*_BASE_TYPES, "application/octet-stream"),
        max_size=1_500_000,
        upload_dir="",
        stations={"c2": Station(project_id=4401,code="c2", name="C2")},
        keep=C2_RUN_FILE_PATTERN,
    ),
}

# Files the C2 logger fetches from its folder (its copies: DATES.TX1,
# TIME.TX1, MEA.DA1, COM.BA1 in its listings) - the measuring days, the
# hour, the sections and the command file. Served from the site's conf/
# folder (geobase_seed copies them from the old server); com.bin lay
# next to them.
C2_DOWNLOADS = ("COM.BAT", "DATES.TXT", "TIME.TXT", "MEA1.DAT", "com.bin")

# Files the geologger PCs fetch from the Afvalzorg folder: their measuring
# plan (V1 / active / 0 / hour / 0 / number of days / day...) and the command
# files configHol2.bat / configSch2.bat. Served from the site's conf/ folder
# (geobase_seed copies them from the old server).
CONFIG_FILE_PATTERN = r"config[A-Za-z0-9]*\.(?:txt|bat)"

# stabi/reply.php's mail (to ProGeo only, mails.send_reply). The PHP's first
# mail had the subject "... smartex t" - a typo, all get the same one now.
REPLY_SUBJECT = "Staatsbibliothek, Leckmeldeanlage smartex"
