"""The rows of an uploaded table - CSV (Excel export, ';' / tab / ',') or
XLSX (first sheet) - as lists of strings. XLSX is read with the standard
library (zipfile + ElementTree): openpyxl is not installed for this alone.

Excel keeps numbers to 15 significant digits: a longer number (an ICCID
typed into a number cell) has lost its last digits already. Such cells come
back in scientific notation ("8.98822806662551E+18"), so the caller can see
and refuse them (is_scientific()) instead of storing a wrong number.
"""
from __future__ import annotations

import csv
import io
import re
import zipfile
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree

MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_XML_BYTES = 20 * 1024 * 1024  # unpacked part of an XLSX (zip bombs)
MAX_ROWS = 5000

_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
_REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_CELL = re.compile(r"^([A-Z]+)\d+$")
_SCIENTIFIC = re.compile(r"^\s*\d+(?:[.,]\d+)?E\+?\d+\s*$", re.IGNORECASE)
_DIGITS = 15


class TableError(ValueError):
    pass


def is_scientific(text) -> bool:
    """Whether a cell is a number in scientific notation (Excel lost digits)."""
    return bool(_SCIENTIFIC.match(str(text or "")))


def read_rows(data: bytes, filename: str = "") -> list[list[str]]:
    """The rows of a CSV or XLSX file (by its content, not only its name)."""
    if len(data) > MAX_FILE_BYTES:
        raise TableError(f"file too large ({len(data) // 1024} KB, at most {MAX_FILE_BYTES // 1024} KB)")
    if data[:4] == b"PK\x03\x04":
        return _xlsx_rows(data)
    if filename.lower().endswith((".xlsx", ".xlsm", ".xls")):
        raise TableError("not an Excel file (.xlsx) - save it as .xlsx or CSV")
    return _csv_rows(data)


# ---------------------------------------------------------------------------- CSV

def _csv_rows(data: bytes) -> list[list[str]]:
    for encoding in ("utf-8-sig", "cp1252"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    lines = [line for line in text.splitlines() if line.strip()]
    if not lines:
        return []
    delimiter = next((char for char in ";\t" if char in lines[0]), ",")
    return [[cell.strip() for cell in row] for row in csv.reader(lines[:MAX_ROWS], delimiter=delimiter)]


# ---------------------------------------------------------------------------- XLSX

def _part(archive, name):
    try:
        info = archive.getinfo(name)
    except KeyError:
        return None
    if info.file_size > MAX_XML_BYTES:
        raise TableError(f"{name}: too large unpacked")
    return ElementTree.fromstring(archive.read(info))


def _text(element):
    """The text of a shared/inline string (rich text: every run)."""
    return "".join(node.text or "" for node in element.iter(f"{{{_NS['m']}}}t"))


def _first_sheet(archive):
    workbook = _part(archive, "xl/workbook.xml")
    rels = _part(archive, "xl/_rels/workbook.xml.rels")
    sheet = workbook.find("m:sheets/m:sheet", _NS) if workbook is not None else None
    if sheet is not None and rels is not None:
        for rel in rels:
            if rel.get("Id") == sheet.get(_REL):
                target = rel.get("Target", "").lstrip("/")
                return target if target.startswith("xl/") else f"xl/{target}"
    return "xl/worksheets/sheet1.xml"


def _number(raw):
    """A number cell as text: integers without ".0"; numbers that lost digits
    (more than Excel's 15) in scientific notation, as Excel shows them."""
    try:
        value = Decimal(raw)
    except InvalidOperation:
        return raw
    if value == value.to_integral_value():
        if len(str(abs(int(value)))) > _DIGITS:
            return f"{value.normalize():E}"
        return str(int(value))
    return format(value.normalize(), "f")


def _column(reference):
    match = _CELL.match(reference or "")
    if not match:
        return None
    index = 0
    for char in match.group(1):
        index = index * 26 + ord(char) - 64
    return index - 1


def _xlsx_rows(data: bytes) -> list[list[str]]:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise TableError("not a readable .xlsx file") from None
    with archive:
        try:
            strings_part = _part(archive, "xl/sharedStrings.xml")
            strings = [_text(item) for item in strings_part.findall("m:si", _NS)] if strings_part is not None else []
            sheet = _part(archive, _first_sheet(archive))
        except ElementTree.ParseError:
            raise TableError("not a readable .xlsx file") from None
    if sheet is None:
        raise TableError("the .xlsx file has no sheet")
    rows = []
    for row in sheet.iterfind("m:sheetData/m:row", _NS):
        cells = {}
        for position, cell in enumerate(row.iterfind("m:c", _NS)):
            column = _column(cell.get("r"))
            column = position if column is None else column
            kind, value = cell.get("t"), cell.find("m:v", _NS)
            if kind == "inlineStr":
                text = _text(cell.find("m:is", _NS)) if cell.find("m:is", _NS) is not None else ""
            elif value is None or value.text is None:
                text = ""
            elif kind == "s":
                index = int(value.text)
                text = strings[index] if 0 <= index < len(strings) else ""
            elif kind in ("str", "e", "b"):
                text = value.text
            else:
                text = _number(value.text)
            cells[column] = text.strip()
        if any(cells.values()):
            rows.append([cells.get(index, "") for index in range(max(cells) + 1)])
        if len(rows) >= MAX_ROWS:
            break
    return rows
