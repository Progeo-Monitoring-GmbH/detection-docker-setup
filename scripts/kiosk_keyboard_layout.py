#!/usr/bin/env python3
"""Builds the layout of the kiosk's on-screen keyboard (run by setup_kiosk.sh).

The keyboard is Onboard with its "Phone" layout. That layout can only be
closed by holding the Return key (a pop-up) - on the kiosk display the
keyboard covers the lower part of the page, and hiding it by itself when the
text field loses the focus is not reliable. So this writes a copy of the
layout with a close key ("X") at the right end of the bottom row, on every
layer: the space bar gets one key narrower, the keys right of it move left.

    kiosk_keyboard_layout.py TARGET_DIR [SOURCE_DIR]

writes TARGET_DIR/ProGeo-Kiosk.onboard (and the layers' SVG files next to it)
from Onboard's layouts in SOURCE_DIR (/usr/share/onboard/layouts) and prints
the layout's path. The close key is Onboard's own "hide" key: the keyboard
comes back with the next text field. Exits with 1 and writes nothing usable
when the Phone layout does not look as expected (another Onboard version) -
setup_kiosk.sh then keeps the plain Phone layout.
"""
import re
import shutil
import sys
from pathlib import Path

SOURCE_DIR = "/usr/share/onboard/layouts"
SOURCE_LAYOUT = "Phone.onboard"
LAYOUT = "ProGeo-Kiosk.onboard"
CLOSE_ID = "hide.kiosk"  # the close key's rectangle in the SVG files
RETURN_KEY = re.compile(r'^([ \t]*)<key\b[^>]*\bid="RTRN"[^>]*/>[ \t]*$', re.MULTILINE)
RECT = re.compile(r"<rect\b[^>]*?/>", re.DOTALL)
SVG_WIDTH = 240.0  # the keys' area; the pop-up's rectangles lie right of it


class LayoutError(Exception):
    pass


def attribute(rect: str, name: str) -> str | None:
    match = re.search(rf'\s{name}="([^"]*)"', rect)
    return match.group(1) if match else None


def number(rect: str, name: str) -> float:
    """A rectangle's coordinate; far outside when it has none."""
    value = attribute(rect, name)
    return float(value) if value is not None else -999.0


def with_attribute(rect: str, name: str, value: float) -> str:
    return re.sub(rf'(\s{name}=")[^"]*(")', rf"\g<1>{value:.5f}\g<2>", rect, count=1)


def add_close_key(svg: str) -> str:
    """The SVG with the bottom row making room for the close key's rectangle."""
    rects = {attribute(rect, "id"): rect for rect in RECT.findall(svg)}
    space = rects.get("SPCE")
    if space is None:
        raise LayoutError("no space bar (SPCE)")
    row, left, width = number(space, "y"), number(space, "x"), number(space, "width")
    # One key of the row and its distance to the next: the keys left of the space bar.
    keys = sorted(
        (number(rect, "x"), number(rect, "width"), number(rect, "height"))
        for rect in rects.values()
        if abs(number(rect, "y") - row) < 1 and 0 <= number(rect, "x") < left
    )
    if not keys:
        raise LayoutError("no key left of the space bar")
    key_x, key_width, key_height = keys[-1]
    pitch = left - key_x
    if not 0 < key_width < pitch < width / 2:
        raise LayoutError("unexpected bottom row")

    right_end = left + width
    for name, rect in rects.items():
        x = number(rect, "x")
        if name == "SPCE":
            changed = with_attribute(rect, "width", width - pitch)
        elif abs(number(rect, "y") - row) < 1 and left < x < SVG_WIDTH:
            changed = with_attribute(rect, "x", x - pitch)
            right_end = max(right_end, x + number(rect, "width"))
        else:
            continue
        svg = svg.replace(rect, changed, 1)

    close = (
        f'<rect\n       id="{CLOSE_ID}"\n       x="{right_end - key_width:.5f}"\n       y="{row:.5f}"\n'
        f'       width="{key_width:.5f}"\n       height="{key_height:.5f}"\n'
        '       style="fill:#e5d8b2;stroke:#000000;stroke-width:1.26315784" />\n    '
    )
    start = svg.index(with_attribute(space, "width", width - pitch))
    return svg[:start] + close + svg[start:]


def add_close_keys(layout: str) -> str:
    """The layout with the close key after the Return key of every layer."""
    layout, count = RETURN_KEY.subn(
        lambda match: f'{match.group(0)}\n{match.group(1)}<key group="bottomrow" id="hide" svg_id="{CLOSE_ID}"/>',
        layout,
    )
    if count == 0:
        raise LayoutError("no Return key (RTRN)")
    return layout.replace('id="Phone"', 'id="ProGeo-Kiosk"', 1)


def build(target: Path, source: Path) -> Path:
    layout = add_close_keys((source / SOURCE_LAYOUT).read_text(encoding="utf-8"))
    names = sorted(set(re.findall(r'filename="([^"]+\.svg)"', layout)))
    if not names:
        raise LayoutError("no SVG files")
    files = {name: add_close_key((source / name).read_text(encoding="utf-8")) for name in names}

    # Only now, with everything built: a failure must not leave half a layout.
    if target.exists():
        shutil.rmtree(target)
    target.mkdir(parents=True)
    for name, svg in files.items():
        (target / name).write_text(svg, encoding="utf-8")
    (target / LAYOUT).write_text(layout, encoding="utf-8")
    return target / LAYOUT


def main() -> int:
    if not 2 <= len(sys.argv) <= 3:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        print(build(Path(sys.argv[1]), Path(sys.argv[2] if len(sys.argv) > 2 else SOURCE_DIR)))
    except (LayoutError, OSError, ValueError, TypeError) as error:
        print(f"kiosk keyboard layout not built: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
