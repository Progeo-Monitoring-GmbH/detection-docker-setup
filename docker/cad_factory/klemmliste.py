"""
Klemmliste PDF -> sensor names per measuring position - the "klemmliste"
mode of the progeo-cad_factory container (cad_reader.py --klemmliste).

A Klemmliste (terminal list) is a table with, among others, the columns
"Sensor" (the sensor's name), "MUX Karte" (the multiplexer card, from 1)
and "PIN" (the card's input, 1-16). The measuring position of a row is

    position = (mux - 1) * PINS_PER_MUX + pin

which is the sensor_order of the location's measure point (or its pair on
a device). The backend gives that point the row's sensor name.

The PDFs come in several variants (Excel exports, CAD title blocks, with and
without ruled tables, columns in any order, headers wrapped over two lines,
tables over several pages, other header names - "dm Leitung" instead of
"Sensor"), so nothing here depends on positions, column order or exact
header names. The columns are found

- by their header text where it is known (HEADER_SYNONYMS), and
- for every column the header doesn't name, by what the column holds
  (infer_columns): PIN whole numbers 1-16, MUX "MUX 1" or small repeating
  numbers, the sensor short names ending in a number ("D_1", "dm 007").

in a grid of cells read in one of two ways:

1. PyMuPDF's table finder (ruled tables): the header is one of a table's
   first rows; a table without one on a later page continues the last one
   when it has as many columns.
2. Otherwise word positions: a header line (or two, when wrapped) with at
   least three labels, one of them a known one; every column spans the room
   up to the middle between its label and the neighbouring ones, each line
   below is cut into them.

Rows without a readable MUX card and pin are skipped (sub-headings, sums);
an empty MUX cell repeats the card above (merged cells). Problems are
reported as warnings, never by guessing.

A location with several controllers has one Klemmliste for all of them: the
column "Measuring Unit" (Messeinheit) names the controller ("Area A", ...),
carried down like the MUX card, and the MUX cards count from 1 again for
each one - the positions are per unit, every row says its "unit".

Some lists give every sensor two rows - its two wires: the one with MUX card
and PIN, the other "block / GE". The sensor's cell spans both, so its name
may stand in either row: a PIN row without a name takes it from the row
right after it, when that one has no PIN of its own but is labelled where
MUX and PIN stand ("block" / "GE") - a sum or a heading leaves them empty.

MPLE lists (Messpunktleisten) number their Messpunkte per MPLE (A1, A2, ...
in every one): with an "MPLE" column - or a sensor column holding "MPLE 53"
("Sensor / line", project 7084) - the name is <MPLE>-<POS> ("149-7" for
Messpunkt A7 of MPLE 149), the MPLE carried down its merged cell; the row
also carries "mple" (149) and "point" (7) - the backend finds the measure
point by them (helper/klemmliste_names.mple_sources). They also have two
"PIN" columns, the LSA strip's and the MUX card's - the rightmost one is the
input. Their inputs run on one after the other down the list (MPLE by MPLE,
in the order they are wired - not by MPLE number, which has gaps of numbers
no MPLE has, e.g. 52-69), so a typo shows: an input taken twice whose row
breaks that run while the next row goes on as if it weren't there is read as
the free input of the run (warned). Inputs the run leaves free are warned
too.
"""
import re
import unicodedata

PINS_PER_MUX = 16

# Normalized header text (normalize_header) -> column. Checked in this
# order, so the specific labels win ("muxkarte" before "karte").
HEADER_SYNONYMS = (
    ("mux", ("muxkarte", "muxcard", "multiplexerkarte", "multiplexer", "muxplatine", "muxnr", "muxnummer", "mux",
             "karte")),
    ("pin", ("pinnr", "pinnummer", "pin", "eingang", "kanal")),
    ("sensor", ("sensorname", "sensorbezeichnung", "sensor", "dmleitung", "dmcable", "dmkabel", "dmsensor",
                "sensorleitung", "sensorcable", "leitung", "messpunkt", "measurementpoint", "measuringpoint",
                "messstelle", "bezeichnung")),
    # Optional: the controller of the row, when one list covers several.
    ("unit", ("measuringunit", "measurementunit", "messeinheit", "mea", "einheit", "unit")),
    # Optional: the MPLE (Messpunktleiste) of the row - its Messpunkte (A1, A2,
    # ...) repeat in every MPLE, the name is <Messpunkt>-<MPLE>.
    ("mple", ("mple",)),
)
# Roles whose rightmost column wins when several have the same label: an
# MPLE list has the LSA strip's "PIN" left of the MUX card's "PIN".
RIGHTMOST_ROLES = {"pin"}
# Words of a header that rule a column out for a role ("Sensor-Typ" names no sensor).
HEADER_EXCLUDES = {"sensor": ("typ", "type", "art", "anzahl", "laenge", "lange")}
COLUMNS = ("sensor", "mux", "pin")

# What the cells of a column hold, for the columns the header doesn't name.
PIN_CELL_RE = re.compile(r"^\d{1,2}$")
MUX_CELL_RE = re.compile(r"^(?:mux|karte|m)\s*[-_.:]?\s*\d{1,2}$", re.IGNORECASE)
SENSOR_CELL_RE = re.compile(r"^[^\W\d_]{1,8}\s*[-_. /]?\s*\d{1,4}[^\W\d_]?$")
# An MPLE cell under another header ("Sensor / line": "MPLE 53") - the prefix is dropped from the name.
MPLE_CELL_RE = re.compile(r"^mple\s*[-_.:]?\s*\d{1,4}$", re.IGNORECASE)
MPLE_PREFIX_RE = re.compile(r"^mple\s*[-_.:]?\s*(?=\d)", re.IGNORECASE)
# A column is taken when this share of its filled cells fits (and enough are filled).
PIN_SHARE, MUX_SHARE, SENSOR_SHARE = 0.8, 0.8, 0.6
MIN_FILLED = 3
# A table counts as a Klemmliste with at least this many readable rows.
MIN_ROWS = 2

# Words of one PDF line are at most this far apart vertically (points).
LINE_TOLERANCE = 3.0
_NUMBER_RE = re.compile(r"\d+")


def normalize_header(text) -> str:
    """'MUX-\\nKarte' -> 'muxkarte', 'Sensor Nr.' -> 'sensornr' (umlauts folded)."""
    text = unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "", text.lower())


def header_match(text) -> tuple | None:
    """(column, rank) a header cell names - sensor / mux / pin, rank 0 the
    best label of HEADER_SYNONYMS - or None for any other column."""
    normalized = normalize_header(text)
    if not normalized:
        return None
    for role, synonyms in HEADER_SYNONYMS:
        for rank, synonym in enumerate(synonyms):
            if normalized == synonym or (len(synonym) > 3 and normalized.startswith(synonym)):
                excluded = HEADER_EXCLUDES.get(role, ())
                if any(word in normalized[len(synonym):] for word in excluded):
                    continue
                return role, rank
    return None


def header_role(text) -> str | None:
    """The column a header cell names (sensor / mux / pin), None for any other."""
    match = header_match(text)
    return match[0] if match else None


def header_roles(cells) -> dict:
    """{role: cell index} of the columns `cells` name - maybe not all three.
    Per column the best label wins ("Sensor" over "Messpunkt"), then the first -
    the last for RIGHTMOST_ROLES (the MUX card's PIN right of the LSA strip's)."""
    best = {}
    for index, cell in enumerate(cells):
        match = header_match(cell)
        if not match:
            continue
        role, rank = match
        if role not in best or rank < best[role][0] or (rank == best[role][0] and role in RIGHTMOST_ROLES):
            best[role] = (rank, index)
    return {role: index for role, (_rank, index) in best.items()}


def header_map(cells) -> dict | None:
    """{role: cell index} when `cells` name all three columns, else None."""
    roles = header_roles(cells)
    return roles if all(role in roles for role in COLUMNS) else None


def _filled(rows, index) -> list:
    return [" ".join(str(row[index]).split()) for row in rows if index < len(row) and str(row[index] or "").strip()]


def _share(values, test) -> float:
    return sum(1 for value in values if test(value)) / len(values) if values else 0.0


def _is_pin(value) -> bool:
    return bool(PIN_CELL_RE.match(value)) and 1 <= int(value) <= PINS_PER_MUX


def infer_columns(known: dict, rows, width) -> dict | None:
    """`known` ({role: index} from the header) completed by what the other
    columns hold - None when a role stays without a column. A column the
    header names for another role is never taken."""
    mapping = dict(known)

    def free():
        return [index for index in range(width) if index not in mapping.values()]

    def best(test, share, minimum=MIN_FILLED, extra=lambda values: True):
        scored = []
        for index in free():
            values = _filled(rows, index)
            if len(values) >= minimum and _share(values, test) >= share and extra(values):
                scored.append((sum(1 for value in values if test(value)), -index, index))
        return max(scored)[2] if scored else None

    if "pin" not in mapping:
        found = best(_is_pin, PIN_SHARE, extra=lambda values: len(set(values)) > 1)
        if found is not None:
            mapping["pin"] = found
    if "mux" not in mapping:
        # "MUX 1", "Karte 2" - or bare card numbers, repeating down the column (merged cells: few filled).
        found = best(lambda value: bool(MUX_CELL_RE.match(value)), MUX_SHARE, minimum=1)
        if found is None:
            found = best(lambda value: bool(PIN_CELL_RE.match(value)) and int(value) >= 1, MUX_SHARE, minimum=1,
                         extra=lambda values: len(set(values)) < len(values) or len(values) <= 2)
        if found is not None:
            mapping["mux"] = found
    if "sensor" not in mapping:
        found = best(lambda value: bool(SENSOR_CELL_RE.match(value)), SENSOR_SHARE)
        if found is not None:
            mapping["sensor"] = found
    return mapping if all(role in mapping for role in COLUMNS) else None


def _readable_rows(rows, mapping) -> int:
    """How many PIN rows have a sensor name under `mapping` - in the row or,
    two rows per sensor, in the next one without a PIN. Is it a Klemmliste at all?"""
    def cell(row, role):
        return clean_name(row[mapping[role]]) if mapping[role] < len(row) else ""

    count = 0
    for index, row in enumerate(rows):
        if first_number(cell(row, "pin")) is None:
            continue
        following = rows[index + 1] if index + 1 < len(rows) else None
        if cell(row, "sensor") or (following and first_number(cell(following, "pin")) is None
                                   and (cell(following, "pin") or cell(following, "mux"))
                                   and cell(following, "sensor")):
            count += 1
    return count


def is_header_row(cells) -> bool:
    """A repeated header (continuation page): it names two of the columns."""
    return len(header_roles(cells)) >= 2


def find_columns(header_rows, data_rows, width) -> dict | None:
    """The columns of a table: the header (one of `header_rows`, merged when
    a header is wrapped is the caller's business) names what it can,
    the cells below tell the rest."""
    cells = [" ".join(str(cell or "").split()) for cell in header_rows]
    if any(PIN_CELL_RE.match(cell) or MUX_CELL_RE.match(cell) for cell in cells):
        return None  # a data row ("MUX 1", a PIN), not a header
    known = _mple_by_content(cells, data_rows, header_roles(cells))
    mapping = infer_columns(known, data_rows, width)
    if not mapping:
        return None
    mapping = _filled_sensor_column(cells, data_rows, mapping)
    if _readable_rows(data_rows, mapping) >= MIN_ROWS:
        return mapping
    return None


def _mple_by_content(cells, data_rows, known) -> dict:
    """`known` with the MPLE column a sensor header hides: the MEA lists of
    project 7084 have "Sensor / line" holding "MPLE 53" (one merged cell for
    its rows) left of "Measurement point" (A1, A2, ... in every MPLE). The
    sensor is then the best other column the header names as one - or the
    one its content tells. Only the rows with a PIN count - the "GE" rows
    between the MPLEs ("block" / "GE") name none."""
    if "mple" in known:
        return known
    named = sorted((match[1], index) for index, cell in enumerate(cells)
                   if (match := header_match(cell)) and match[0] == "sensor")
    if "pin" in known:
        data_rows = [row for row in data_rows
                     if known["pin"] < len(row) and first_number(clean_name(row[known["pin"]])) is not None]
    for _rank, index in named:
        values = _filled(data_rows, index)
        if values and _share(values, lambda value: bool(MPLE_CELL_RE.match(value))) >= MUX_SHARE:
            others = [other for _rank_, other in named if other != index]
            known = {role: column for role, column in known.items() if role != "sensor"}
            if others:
                known["sensor"] = others[0]
            return {**known, "mple": index}
    return known


def _filled_sensor_column(cells, data_rows, mapping) -> dict:
    """`mapping` with the sensor column the header names that gives the most
    rows a name - the best label on a tie. The MEA lists of project 7011 have
    "Sensor / Leitung" (the Sammelleitung "SL 2", one merged cell for all its
    rows) left of "Messpunkt" (the sensors "mx 10", "mx 11", ...)."""
    named = sorted((rank, index) for index, cell in enumerate(cells)
                   if (match := header_match(cell)) and match[0] == "sensor"
                   for rank in (match[1],) if index not in {mapping[role] for role in mapping if role != "sensor"})
    if len(named) < 2:
        return mapping
    scored = [(_readable_rows(data_rows, {**mapping, "sensor": index}), -position, index)
              for position, (_rank, index) in enumerate(named)]
    return {**mapping, "sensor": max(scored)[2]}


def first_number(text) -> int | None:
    match = _NUMBER_RE.search(str(text or ""))
    return int(match.group()) if match else None


def clean_name(text) -> str:
    return " ".join(str(text or "").split())


def mple_name(messpunkt, mple) -> tuple:
    """(name, mple, point) of an MPLE list's row: "A7" of MPLE "149" ->
    ("149-7", 149, 7). A Messpunkt without a number keeps its text
    ("149-Reserve", point None); a MPLE that is no number stays text."""
    number = first_number(mple)
    mple_value = number if number is not None and str(number) == mple else mple
    point = first_number(messpunkt)
    return f"{mple}-{point if point is not None else messpunkt}", mple_value, point


def _input(position) -> tuple:
    """(mux, pin) of a measuring position."""
    return (position - 1) // PINS_PER_MUX + 1, (position - 1) % PINS_PER_MUX + 1


def _ranges(positions) -> list:
    """[(first, last)] of the runs in the sorted `positions`."""
    runs = []
    for position in positions:
        if runs and position == runs[-1][1] + 1:
            runs[-1][1] = position
        else:
            runs.append([position, position])
    return [tuple(run) for run in runs]


class RowCollector:
    """Turns table rows ({role: text}) into Klemmliste entries."""

    def __init__(self):
        self.rows = []
        self.warnings = []
        self.units = []  # in the order of the list
        # Every row with an input, in the list's order - checked and made unique by finish().
        self._entries = []
        self._last_mux = None
        self._unit = None
        # The MPLE of the rows - merged over them, carried down (and across
        # pages, like the unit) until the next one.
        self._mple = None
        # A PIN row without a name: its name may follow in the next row (two rows per sensor).
        self._pending = None

    def restart(self):
        """A new table: a merged MUX cell never reaches across tables (a
        measuring unit and a pending name do - pages break anywhere)."""
        self._last_mux = None

    def add(self, cells: dict, page: int) -> None:
        name = clean_name(cells.get("sensor"))
        mux_text = clean_name(cells.get("mux"))
        pin_text = clean_name(cells.get("pin"))
        unit_text = clean_name(cells.get("unit"))
        if unit_text and unit_text != self._unit:
            self._flush()
            self._unit = unit_text
            self._last_mux = None
            self._mple = None
            if unit_text not in self.units:
                self.units.append(unit_text)
        mple_text = MPLE_PREFIX_RE.sub("", clean_name(cells.get("mple")))
        if mple_text:
            self._mple = mple_text
        mple = None
        if name and "mple" in cells and self._mple and name != self._mple:
            name, mple, point = mple_name(name, self._mple)
            mple = {"mple": mple, "point": point}
        pin = first_number(pin_text)
        mux = first_number(mux_text) if mux_text else self._last_mux
        if mux_text:
            self._last_mux = mux
        if pin is None or mux is None:
            # A row without an input: the second wire of the PIN row above
            # ("block" / "GE" where MUX and PIN stand) may carry its name - not
            # a sum or a heading (nothing there), and not its own "GE" label.
            second_wire = bool(pin_text or mux_text)
            if name and self._pending and second_wire and name not in (pin_text, mux_text):
                self._store(self._pending, name, mple)
                self._pending = None
            return
        self._flush()
        entry = {"unit": self._unit, "mux": mux, "pin": pin, "page": page}
        if not name:
            self._pending = entry
            return
        self._store(entry, name, mple)

    def finish(self):
        """The end of the list: a PIN row still waiting for its name has none.
        Then the MPLE runs are checked and every input kept once (the first)."""
        self._flush()
        units = list(dict.fromkeys(entry["unit"] for entry in self._entries))
        for unit in units:
            entries = [entry for entry in self._entries if entry["unit"] == unit]
            if any("mple" in entry for entry in entries):
                self._repair_run(entries)
        positions = {}
        for entry in self._entries:
            key = (entry["unit"], entry["position"])
            if key in positions:
                if positions[key] != entry["sensor"]:
                    self.warnings.append(
                        f"Page {entry['page']}: position {entry['position']} ({self._where(entry)}) twice: "
                        f"'{positions[key]}' and '{entry['sensor']}' - the first is kept")
                continue
            positions[key] = entry["sensor"]
            self.rows.append(entry)
        for unit in units:
            if any("mple" in entry for entry in self._entries if entry["unit"] == unit):
                self._warn_free_inputs(unit, {position for (key_unit, position) in positions if key_unit == unit})
        self._entries = []

    def _repair_run(self, entries):
        """An input taken twice whose row breaks the run (the input before + 1)
        while the next row goes on from the input before + 2 - and that input
        is free: a typo, read as the free input."""
        taken = {}
        for entry in entries:
            taken[entry["position"]] = taken.get(entry["position"], 0) + 1
        for before, entry, after in zip(entries, entries[1:], entries[2:], strict=False):  # sliding window of 3
            expected = before["position"] + 1
            if (entry["position"] == expected or taken[entry["position"]] < 2 or taken.get(expected)
                    or after["position"] != expected + 1):
                continue
            unit = f"{entry['unit']}: " if entry["unit"] else ""
            was = f"MUX {entry['mux']} PIN {entry['pin']}"
            taken[entry["position"]] -= 1
            taken[expected] = 1
            entry["mux"], entry["pin"] = _input(expected)
            entry["position"] = expected
            self.warnings.append(
                f"Page {entry['page']}: {unit}{entry['sensor']}: {was} is taken twice and breaks the run "
                f"(MUX {before['mux']} PIN {before['pin']} before, MUX {after['mux']} PIN {after['pin']} after) - "
                f"read as MUX {entry['mux']} PIN {entry['pin']}, check the list")

    def _warn_free_inputs(self, unit, positions):
        """The inputs an MPLE list's run leaves free (up to its last one)."""
        free = sorted(set(range(1, max(positions, default=0) + 1)) - positions)
        if not free:
            return

        def name(position):
            return "MUX {} PIN {}".format(*_input(position))

        runs = [name(first) if first == last else f"{name(first)} - {name(last)}" for first, last in _ranges(free)]
        prefix = f"{unit}: " if unit else ""
        self.warnings.append(f"{prefix}{len(free)} input(s) without a sensor: {', '.join(runs)}")

    def _flush(self):
        if self._pending:
            entry = self._pending
            self._pending = None
            self.warnings.append(f"Page {entry['page']}: {self._where(entry)} has no sensor name - skipped")

    @staticmethod
    def _where(entry):
        unit = f"{entry['unit']}: " if entry["unit"] else ""
        return f"{unit}MUX {entry['mux']} PIN {entry['pin']}"

    def _store(self, entry, name, mple=None):
        mux, pin, page = entry["mux"], entry["pin"], entry["page"]
        if not 1 <= pin <= PINS_PER_MUX or mux < 1:
            self.warnings.append(
                f"Page {page}: {name}: {self._where(entry)} is no valid input (PIN 1-{PINS_PER_MUX}) - skipped")
            return
        position = (mux - 1) * PINS_PER_MUX + pin
        self._entries.append({"sensor": name, "mux": mux, "pin": pin, "position": position, "page": page,
                              "unit": entry["unit"], **(mple or {})})


# -- 1. ruled tables ----------------------------------------------------------

def _cell_text(words, bbox) -> str:
    """The words whose middle lies in the cell `bbox`, line by line - not the
    table finder's own cell text, which tears words apart ("D_124" came out
    as "D 124\n_" in the 7078 Klemmliste)."""
    if bbox is None:
        return ""  # a merged cell - the collector repeats the MUX card above
    x0, y0, x1, y1 = bbox
    inside = [word for word in words
              if x0 <= (word[0] + word[2]) / 2 <= x1 and y0 <= (word[1] + word[3]) / 2 <= y1]
    inside.sort(key=lambda word: (round((word[1] + word[3]) / 2 / LINE_TOLERANCE), word[0]))
    return " ".join(word[4] for word in inside)


def _table_rows(page) -> list:
    """The tables PyMuPDF finds on `page`, each as a list of rows of cell texts."""
    try:
        try:
            # use_layout=False: PyMuPDF 2.x would gate the finder by its ML layout
            # analyzer, which needs onnxruntime - not in the image (no Python 3.15
            # wheel). Without it: the line/text-based finder, as in PyMuPDF 1.x.
            found = page.find_tables(use_layout=False)
        except TypeError:  # PyMuPDF 1.x: no use_layout, always line/text-based
            found = page.find_tables()
    except Exception:  # noqa: BLE001 - no table finder (old PyMuPDF) or a page it chokes on
        return []
    if found is None:  # PyMuPDF 2.x reports a failure on stdout and returns None
        return []
    words = page.get_text("words")
    tables = []
    for table in found.tables:
        try:
            rows = [[_cell_text(words, cell) for cell in row.cells] for row in table.rows]
        except AttributeError:  # an old PyMuPDF without cell boxes
            rows = [[cell or "" for cell in row] for row in table.extract()]
        tables.append(rows)
    return tables


def _read_tables(doc, collector, log) -> bool:
    columns = None
    width = None
    used = False
    for page_number, page in enumerate(doc, start=1):
        for rows in _table_rows(page):
            collector.restart()
            start = 0
            row_width = max((len(row) for row in rows), default=0)
            for index, row in enumerate(rows[:4]):  # the header is near the top
                mapping = find_columns(row, rows[index + 1:], row_width)
                if mapping:
                    columns, width, start = mapping, len(row), index + 1
                    named = set(header_roles(row))
                    guessed = [role for role in COLUMNS if role not in named]
                    if guessed:
                        log(f"Page {page_number}: column(s) {', '.join(guessed)} found by their content "
                            f"(header: {', '.join(clean_name(row[mapping[role]]) or '-' for role in guessed)})")
                    break
            else:
                if columns is None or not rows or len(rows[0]) != width:
                    continue  # no Klemmliste table (title block, legend)
                log(f"Page {page_number}: table continues the Klemmliste above")
            used = True
            for row in rows[start:]:
                if is_header_row(row):
                    continue
                collector.add({role: row[index] if index < len(row) else "" for role, index in columns.items()},
                              page_number)
    return used


# -- 2. word positions --------------------------------------------------------

def _lines(page) -> list:
    """The words of `page` grouped into lines (top to bottom), each a list of (x0, x1, text) left to right."""
    words = sorted(page.get_text("words"), key=lambda word: ((word[1] + word[3]) / 2, word[0]))
    lines = []
    for x0, y0, x1, y1, text, *_ in words:
        middle = (y0 + y1) / 2
        if lines and abs(lines[-1][0] - middle) <= LINE_TOLERANCE:
            lines[-1][1].append((x0, x1, text))
        else:
            lines.append([middle, [(x0, x1, text)]])
    return [sorted(words, key=lambda word: word[0]) for _middle, words in lines]


def _labels(line) -> list:
    """The column labels of a header line: words closer than a gap merged ("MUX Karte")."""
    labels = []
    for x0, x1, text in line:
        if labels and x0 - labels[-1][1] < 6:
            labels[-1] = (labels[-1][0], x1, f"{labels[-1][2]} {text}")
        else:
            labels.append((x0, x1, text))
    return labels


def _cut(line, bounds) -> list:
    """The words of `line` as cells, one per column (left, right)."""
    cells = [[] for _bound in bounds]
    for x0, x1, text in line:
        middle = (x0 + x1) / 2
        for index, (left, right) in enumerate(bounds):
            if left <= middle < right:
                cells[index].append(text)
    return [" ".join(words) for words in cells]


def _header_columns(lines, index) -> tuple | None:
    """(columns {role: (left, right)}, lines used) when line `index` - alone or
    with the next one, for headers wrapped over two lines - is the header of a
    Klemmliste: at least three labels, its roles named or found below."""
    for used in (1, 2):
        if index + used > len(lines):
            break
        # Every line of a header is free of data ("MUX 1", a PIN) - two data
        # lines stacked would look like a wrapped header otherwise.
        if any(PIN_CELL_RE.match(label[2]) or MUX_CELL_RE.match(label[2])
               for line in lines[index:index + used] for label in _labels(line)):
            break
        labels = _labels(sorted((word for line in lines[index:index + used] for word in line),
                                key=lambda word: word[0]))
        # Words stacked in one column ("MUX" over "Karte") become one label.
        merged = []
        for label in labels:
            if merged and label[0] < merged[-1][1] - 2:
                merged[-1] = (min(merged[-1][0], label[0]), max(merged[-1][1], label[1]),
                              f"{merged[-1][2]} {label[2]}")
            else:
                merged.append(label)
        # Without a ruled table the columns come from the labels: at least one
        # of them has to be a known one (Sensor, MUX Karte, PIN, ...). A header
        # of unknown words only may be no header at all, or leave a column
        # without a label that smears into its neighbours - and how its words
        # group depends on the PDF library's font metrics. Ruled tables have
        # their columns from the grid and need no known label.
        if len(merged) < 3 or not header_roles([label[2] for label in merged]):
            continue
        bounds = []
        for position, label in enumerate(merged):
            left = (merged[position - 1][1] + label[0]) / 2 if position else float("-inf")
            right = (label[1] + merged[position + 1][0]) / 2 if position + 1 < len(merged) else float("inf")
            bounds.append((left, right))
        data = [_cut(line, bounds) for line in lines[index + used:]]
        mapping = find_columns([label[2] for label in merged], data, len(merged))
        if not mapping:
            continue
        return {role: bounds[index_] for role, index_ in mapping.items()}, used
    return None


def _read_words(doc, collector, log) -> bool:
    used = False
    columns = None
    for page_number, page in enumerate(doc, start=1):
        lines = _lines(page)
        start = 0
        for index in range(len(lines)):
            header = _header_columns(lines, index)
            if header:
                columns, skip = header
                start = index + skip
                break
        else:
            if columns is None:
                continue
            log(f"Page {page_number}: no header - the columns of the page before are used")
        used = True
        collector.restart()
        for line in lines[start:]:
            cells = {role: [] for role in columns}
            for x0, x1, text in line:
                middle = (x0 + x1) / 2
                for role, (left, right) in columns.items():
                    if left <= middle < right:
                        cells[role].append(text)
            collector.add({role: " ".join(words) for role, words in cells.items()}, page_number)
    return used


def read_klemmliste(path, log=lambda _line: None) -> dict:
    """{"rows": [{"sensor", "mux", "pin", "position", "page"}], "warnings": [...],
    "method": "tables" | "words" | None} of the Klemmliste PDF at `path`."""
    # Not "import fitz": that alias prints a deprecation notice to stdout,
    # which carries the JSON result.
    import pymupdf

    with pymupdf.open(path) as doc:
        log(f"Klemmliste: {doc.page_count} page(s)")
        for method, reader in (("tables", _read_tables), ("words", _read_words)):
            collector = RowCollector()
            used = reader(doc, collector, log)
            collector.finish()
            if used and collector.rows:
                log(f"Klemmliste: {len(collector.rows)} sensor(s) read from the {method}")
                order = {unit: index for index, unit in enumerate(collector.units)}
                rows = sorted(collector.rows, key=lambda row: (order.get(row["unit"], -1), row["position"]))
                units = [{"unit": unit, "rows": sum(1 for row in rows if row["unit"] == unit)}
                         for unit in collector.units]
                for unit in units:
                    log(f"Klemmliste: measuring unit {unit['unit']}: {unit['rows']} sensor(s)")
                return {"rows": rows, "warnings": collector.warnings, "method": method, "units": units}
            log(f"Klemmliste: nothing found by {method}")
    reason = "No table with sensor names, MUX cards and PINs found (e.g. the columns Sensor, MUX Karte and PIN)"
    return {"rows": [], "warnings": [reason], "method": None, "units": []}
