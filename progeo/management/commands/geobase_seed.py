"""Take over what the GeobaseWEB endpoints read from the old server's folder:

    manage.py geobase_seed /path/to/geoBase [--force]

- Afvalzorg/config*.txt, config*.bat, email_*.txt     -> GEOBASE_DIR/Afvalzorg/conf/
- Afvalzorg/files/lname_*.txt and the database zips   -> GEOBASE_DIR/Afvalzorg/files/
  (exec_<st>.php mails the database named in lname_<st>.txt)
- Afvalzorg/files/smartex/s*.txt (the DATA.TXT uploads) -> GEOBASE_DIR/Afvalzorg/files/smartex/
- krefeld/files/TAB.HTM (the status table)            -> GEOBASE_DIR/krefeld/files/
- C2/COM.BAT, DATES.TXT, TIME.TXT, MEA1.DAT, com.bin  -> GEOBASE_DIR/C2/conf/ (the logger fetches them)
- C2's day files *.tmd / *.tld (also in year folders) -> GEOBASE_DIR/C2/ (geobase_import imports them)

Existing files are kept unless --force: conf/ may have been edited since.
"""

import re
import shutil
from pathlib import Path

from django.core.management.base import BaseCommand, CommandError

from progeo.v1.legacy.geobase import storage
from progeo.v1.legacy.geobase.sites import C2_DOWNLOADS, C2_RUN_FILE_PATTERN

_CONF_FILES = re.compile(r"^(config[A-Za-z0-9]*\.(?:txt|bat)|email_[a-z]+(?:_mod)?\.txt)$")
_FILES = re.compile(r"^(lname_[a-z]+\.txt|database_\d{8}_\d{6}\.zip)$")
_SMARTEX_FILE = re.compile(r"^s\d+(?:_\d+)?\.txt$")
_C2_RUN_FILE = re.compile(rf"^{C2_RUN_FILE_PATTERN}$")
_YEAR = re.compile(r"^\d{4}$")


class Command(BaseCommand):
    help = "Copy the GeobaseWEB station files from the old server's folder."

    def add_arguments(self, parser):
        parser.add_argument("source", help="the old GeobaseWEB folder (with Afvalzorg/, krefeld/, stabi/, C2/)")
        parser.add_argument("--force", action="store_true", help="overwrite existing files")

    def handle(self, *args, **options):
        source = Path(options["source"])
        force = options["force"]
        if not (source / "Afvalzorg").is_dir():
            raise CommandError(f"{source}: no Afvalzorg folder")

        def copy(src: Path, target: Path, quiet=False) -> bool:
            if target.exists() and not force:
                if not quiet:
                    self.stdout.write(f"  kept    {target}")
                return False
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, target)
            if not quiet:
                self.stdout.write(f"  copied  {target}")
            return True

        def copy_folder(folder: Path, pattern, target_dir: Path):
            """The matching files of `folder` - one summary line, not one per file."""
            if not folder.is_dir():
                return
            files = [path for path in sorted(folder.iterdir()) if path.is_file() and pattern.match(path.name)]
            copied = sum(copy(path, target_dir / path.name, quiet=True) for path in files)
            self.stdout.write(f"  {target_dir}: {copied} copied, {len(files) - copied} kept")

        afvalzorg = source / "Afvalzorg"
        for path in sorted(afvalzorg.iterdir()):
            if path.is_file() and _CONF_FILES.match(path.name):
                copy(path, storage.conf_dir("Afvalzorg") / path.name)
        for path in sorted((afvalzorg / "files").iterdir()):
            if path.is_file() and _FILES.match(path.name):
                copy(path, storage.upload_dir("Afvalzorg") / path.name)
        copy_folder(afvalzorg / "files" / "smartex", _SMARTEX_FILE, storage.upload_dir("Afvalzorg") / "smartex")

        table = source / "krefeld" / "files" / "TAB.HTM"
        if table.is_file():
            copy(table, storage.upload_dir("krefeld") / table.name)

        c2 = source / "C2"
        if c2.is_dir():
            for name in C2_DOWNLOADS:
                if (c2 / name).is_file():
                    copy(c2 / name, storage.conf_dir("C2") / name)
            folders = [c2, *(path for path in sorted(c2.iterdir()) if path.is_dir() and _YEAR.match(path.name))]
            for folder in folders:
                copy_folder(folder, _C2_RUN_FILE, storage.site_dir("C2") / folder.relative_to(c2))
