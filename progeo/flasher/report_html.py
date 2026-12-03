"""A report of the LUA Flasher as the admin shows it (admin.RouterReportAdmin):
tables of the device, the modems, the steps and the Wi-Fi measurement, and
the measurement's series as a chart - inline SVG drawn here, no scripts, no
external files.

Everything from the report is user input: it only reaches the page through
format_html / escape."""

import json
import math

from django.utils.html import escape, format_html, format_html_join
from django.utils.safestring import mark_safe

from progeo.flasher.reports import RATING_LABELS, rating, wifi_measurement

EMPTY = "–"
# The rating's dot - the label next to it says the same, never the color alone.
RATING_COLORS = {"excellent": "#008a17", "good": "#5fae3c", "fair": "#f2a600", "poor": "#ec4647",
                 "none": "#9c9c9c"}


# ---------------------------------------------------------------------------- values

def num(value, digits=0, unit=""):
    """A number the German way (decimal comma, real minus) - "–" for None."""
    if value is None:
        return EMPTY
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        return str(value)
    result = f"{value:.{digits}f}".replace(".", ",").replace("-", "−")
    return f"{result} {unit}" if unit else result


def clock(seconds):
    """Seconds as m:ss (h:mm:ss from an hour on)."""
    if seconds is None:
        return EMPTY
    total = round(seconds)
    sign, total = ("−", -total) if total < 0 else ("", total)
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{sign}{hours}:{minutes:02d}:{secs:02d}" if hours else f"{sign}{minutes}:{secs:02d}"


def plain(value):
    """A raw JSON value of the report as text."""
    if value is None:
        return EMPTY
    if isinstance(value, bool):
        return "ja" if value else "nein"
    if isinstance(value, dict | list):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def badge(value):
    """A quality or rating: colored dot and label - "–" if unknown."""
    known = rating(value)
    if known is None:
        return EMPTY if value is None else plain(value)
    return format_html('<span class="flasher-badge" style="white-space: nowrap;">'
                       '<span style="color: {};" aria-hidden="true">●</span> {}</span>',
                       RATING_COLORS[known], RATING_LABELS[known])


def _range(low, high, digits=0, unit=""):
    if low is None and high is None:
        return EMPTY
    if low == high or high is None or low is None:
        return num(low if low is not None else high, digits, unit)
    return f"{num(low, digits)} … {num(high, digits, unit)}"


# ---------------------------------------------------------------------------- tables

STYLE = mark_safe(
    "<style>"
    ".flasher-report { border-collapse: collapse; margin: 0 0 0.5em; }"
    ".flasher-report th, .flasher-report td { padding: 3px 10px 3px 0; text-align: left; vertical-align: top;"
    " border-bottom: 1px solid var(--hairline-color, #e8e8e8); }"
    ".flasher-report thead th { font-weight: 600; color: var(--body-quiet-color, #666); }"
    ".flasher-report td.num { text-align: right; font-variant-numeric: tabular-nums; }"
    "</style>"
)


def _cells(row, numeric):
    return format_html_join(
        "", "{}", ((format_html('<td class="num">{}</td>', cell) if index in numeric else format_html("<td>{}</td>", cell),)
                   for index, cell in enumerate(row)))


def table(head, rows, numeric=()):
    """A table: `head` the column titles, `rows` lists of cells (plain text or
    safe HTML), the columns in `numeric` right-aligned."""
    header = format_html("<thead><tr>{}</tr></thead>", format_html_join("", "<th>{}</th>", ((h,) for h in head)))
    body = format_html_join("", "<tr>{}</tr>", ((_cells(row, set(numeric)),) for row in rows))
    return format_html('{}<table class="flasher-report">{}<tbody>{}</tbody></table>', STYLE, header, body)


def pairs(rows):
    """A two-column table: label, value."""
    body = format_html_join("", "<tr><th>{}</th><td>{}</td></tr>", rows)
    return format_html('{}<table class="flasher-report"><tbody>{}</tbody></table>', STYLE, body)


def device_table(data):
    template = data.get("template_id")
    if template is not None and data.get("template_version") is not None:
        template = f"{plain(template)} (Version {plain(data.get('template_version'))})"
    return pairs([
        ("Modell", plain(data.get("model"))),
        ("Produktcode", plain(data.get("product_code"))),
        ("IMEI", plain(data.get("imei"))),
        ("MAC", plain(data.get("mac"))),
        ("Firmware", plain(data.get("firmware"))),
        ("WLAN-SSID", plain(data.get("wifi_ssid"))),
        ("Vorlage", plain(template)),
        ("Eigenes Passwort", plain(data.get("own_password"))),
        ("DHCP-Clients", plain(data.get("dhcp_clients"))),
        ("Telefon", plain(data.get("phone"))),
    ])


def modems_table(data):
    modems = data.get("modems")
    if not isinstance(modems, list) or not modems:
        return "keine Modems im Bericht"
    rows = []
    for modem in modems:
        if not isinstance(modem, dict):
            rows.append([plain(modem), *[EMPTY] * 9])
            continue
        rows.append([
            plain(modem.get("operator")), plain(modem.get("technology")), plain(modem.get("band")),
            plain(modem.get("rssi")), plain(modem.get("rsrp")), plain(modem.get("rsrq")), plain(modem.get("sinr")),
            badge(modem.get("quality")), plain(modem.get("iccid")), plain(modem.get("sim_state")),
        ])
    return table(["Betreiber", "Technik", "Band", "RSSI (dBm)", "RSRP (dBm)", "RSRQ (dB)", "SINR (dB)", "Qualität",
                  "ICCID", "SIM"], rows, numeric=(3, 4, 5, 6))


def steps_html(data):
    steps = data.get("steps_done")
    if not isinstance(steps, list):
        return plain(steps)
    if not steps:
        return EMPTY
    return format_html("<ul style=\"margin: 0; padding-left: 1.2em;\">{}</ul>",
                       format_html_join("", "<li>{}</li>", ((plain(step),) for step in steps)))


def note_html(data):
    note = data.get("note")
    if note is None or note == "":
        return EMPTY
    return format_html('<div style="white-space: pre-wrap;">{}</div>', plain(note))


# ---------------------------------------------------------------------------- wifi measurement

def _frequency(mhz):
    if mhz is None:
        return EMPTY
    band = "2,4 GHz" if mhz < 3000 else "5 GHz" if mhz < 5925 else "6 GHz"
    return f"{num(mhz)} MHz ({band})"


def _probe(probe):
    method = {"icmp": "ICMP-Ping", "tcp": "TCP-Verbindung"}.get(probe.get("method"), probe.get("method") or EMPTY)
    parts = [method]
    if probe.get("interval_ms") is not None:
        parts.append(f"alle {num(probe['interval_ms'])} ms")
    if probe.get("timeout_ms") is not None:
        parts.append(f"Timeout {num(probe['timeout_ms'])} ms")
    return ", ".join(parts)


def _loss(stats):
    if stats.get("sent") is None and stats.get("lost") is None:
        return EMPTY
    return f"{num(stats.get('lost'))} von {num(stats.get('sent'))} ({num(stats.get('loss_pct'), 2, '%')})"


def _rtt(stats):
    values = [stats.get(key) for key in ("rtt_median_ms", "rtt_p95_ms", "rtt_max_ms")]
    if all(value is None for value in values):
        return EMPTY
    return " / ".join(num(value, 1) for value in values) + " ms"


def _rssi(stats, unit=""):
    """Median (min … max) - without the brackets when there is no range."""
    median = num(stats.get("rssi_median_dbm"), 0, unit)
    spread = _range(stats.get("rssi_min_dbm"), stats.get("rssi_max_dbm"), 0, unit)
    return median if spread == EMPTY else f"{median} ({spread})"


def wifi_summary(data):
    measurement, _problems = wifi_measurement(data)
    if measurement is None:
        return "keine WLAN-Messung im Bericht"
    stats = measurement["summary"] or {}
    return pairs([
        ("Bewertung", badge(stats.get("rating"))),
        ("SSID", measurement["ssid"] or EMPTY),
        ("Frequenz", _frequency(measurement["frequency_mhz"])),
        ("Beginn", measurement["started"] or EMPTY),
        ("Dauer", clock(measurement["duration_s"])),
        ("Messung", _probe(measurement["probe"])),
        ("Pakete verloren", _loss(stats)),
        ("RTT Median / p95 / Max", _rtt(stats)),
        ("Jitter", num(stats.get("jitter_ms"), 1, "ms")),
        ("RSSI Median (Min … Max)", _rssi(stats, "dBm")),
        ("Link Median", num(stats.get("link_median_mbps"), 0, "Mbit/s")),
    ])


def wifi_points_table(data):
    measurement, _problems = wifi_measurement(data)
    if measurement is None:
        return EMPTY
    points = measurement["points"]
    if not points:
        return "keine benannten Messpunkte" if points is not None else EMPTY
    rows = []
    for index, point in enumerate(points):
        stats = point["summary"] or {}
        rows.append([
            point["label"] or f"Punkt {index + 1}", clock(point["start_s"]), clock(point["end_s"]),
            badge(stats.get("rating")), _loss(stats), num(stats.get("rtt_median_ms"), 1),
            num(stats.get("rtt_p95_ms"), 1),
            _rssi(stats),
            num(stats.get("link_median_mbps")),
        ])
    return table(["Messpunkt", "von", "bis", "Bewertung", "Pakete verloren", "RTT Median (ms)", "RTT p95 (ms)",
                  "RSSI Median (Min … Max) dBm", "Link (Mbit/s)"], rows, numeric=(1, 2, 5, 6, 7, 8))


# ---------------------------------------------------------------------------- chart

WIDTH = 900
LEFT, RIGHT = 58, 16
LABEL_Y = 30           # baseline of the measuring points' labels
STRIP_TOP, STRIP_H = 36, 12
RTT_TOP, RTT_H = 62, 150
RSSI_TITLE_Y = RTT_TOP + RTT_H + 24
RSSI_TOP, RSSI_H = RSSI_TITLE_Y + 8, 110
AXIS_Y = RSSI_TOP + RSSI_H
HEIGHT = AXIS_Y + 26
SPAN_TOP = LABEL_Y - 12
MAX_HOVER = 600        # hover areas at most - more buckets share one
RTT_TOPS = (10, 30, 100, 300, 1000, 3000, 10000, 30000)
# The app's RSSI thresholds of its rating.
RSSI_THRESHOLDS = ((-60, "sehr gut"), (-67, "gut"), (-75, "mäßig"))
# Colors of the series (fixed - the admin's own variables for text and grid).
CHART_STYLE = """
.wm-chart { width: 100%; max-width: 960px; height: auto; display: block; }
.wm-chart text { fill: var(--body-quiet-color, #666); font-size: 11px; font-family: inherit; }
.wm-chart .wm-title { fill: var(--body-fg, #333); font-weight: 600; }
.wm-chart .wm-label { fill: var(--body-fg, #333); }
.wm-grid { stroke: var(--hairline-color, #e8e8e8); stroke-width: 1; }
.wm-axis { stroke: var(--border-color, #ccc); stroke-width: 1; }
.wm-span-a { fill: var(--body-fg, #333); fill-opacity: 0.045; }
.wm-span-b { fill: var(--body-fg, #333); fill-opacity: 0.09; }
.wm-bound { stroke: var(--body-quiet-color, #666); stroke-width: 1; }
.wm-band { fill: #257de0; fill-opacity: 0.22; }
.wm-rtt { stroke: #257de0; stroke-width: 2; fill: none; stroke-linejoin: round; stroke-linecap: round; }
.wm-rssi { stroke: #6a4ce2; stroke-width: 2; fill: none; stroke-linejoin: round; stroke-linecap: round; }
.wm-loss { fill: #ec4647; }
.wm-strip { fill: none; stroke: var(--hairline-color, #e8e8e8); stroke-width: 1; }
.wm-hit { fill: var(--body-fg, #333); fill-opacity: 0; }
.wm-hit:hover { fill-opacity: 0.1; }
.wm-legend { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0 0 4px; font-size: 12px; }
.wm-legend span { white-space: nowrap; }
.wm-key { display: inline-block; width: 14px; height: 10px; margin-right: 5px; vertical-align: middle; }
"""
LEGEND = (
    ("height: 2px; background: #257de0;", "RTT Median"),
    ("background: rgba(37, 125, 224, 0.22);", "RTT Median bis Max"),
    ("background: #ec4647;", "Paketverlust (Anteil je Intervall)"),
    ("height: 2px; background: #6a4ce2;", "RSSI"),
    ("background: rgba(128, 128, 128, 0.18);", "Messpunkt"),
)


def _f(value):
    return f"{value:.1f}"


def _nice_step(span, ticks=8):
    for step in (1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400):
        if span / step <= ticks:
            return step
    return span / ticks


def _runs(values):
    """Index runs [(first, last), ...] where values are not None."""
    runs, start = [], None
    for index, value in enumerate(values):
        if value is not None and start is None:
            start = index
        elif value is None and start is not None:
            runs.append((start, index - 1))
            start = None
    if start is not None:
        runs.append((start, len(values) - 1))
    return runs


def _path(xs, ys):
    """A path through (x, y), broken where y is None - a lone value as a dot."""
    parts = []
    for first, last in _runs(ys):
        points = [f"{_f(xs[i])} {_f(ys[i])}" for i in range(first, last + 1)]
        parts.append("M" + " L".join(points) + (" l0.01 0" if first == last else ""))
    return " ".join(parts)


def _minmax(values):
    known = [value for value in values if value is not None]
    return (min(known), max(known)) if known else (None, None)


def _hover_title(series, times, first, last, bucket_s):
    start, end = times[first], times[last]
    sent = [value for value in series["sent"][first:last + 1] if value is not None]
    lost = [value for value in series["lost"][first:last + 1] if value is not None]
    median = _minmax(series["rtt_median_ms"][first:last + 1])
    top = _minmax(series["rtt_max_ms"][first:last + 1])[1]
    rssi = _minmax(series["rssi_dbm"][first:last + 1])
    link = _minmax(series["link_mbps"][first:last + 1])
    lines = [
        f"{clock(start)} – {clock(end + bucket_s)}",
        f"gesendet {num(sum(sent)) if sent else EMPTY}, verloren {num(sum(lost)) if lost else EMPTY}",
        f"RTT Median {_range(*median, 1, 'ms')}, Max {num(top, 1, 'ms')}",
        f"RSSI {_range(*rssi, 0, 'dBm')}, Link {_range(*link, 0, 'Mbit/s')}",
    ]
    return "\n".join(lines)


def wifi_chart(data):
    """The series of the Wi-Fi measurement as SVG - "" without usable series."""
    measurement, _problems = wifi_measurement(data)
    series = (measurement or {}).get("series")
    if not series or not series["length"]:
        return ""
    n, bucket_s = series["length"], series["bucket_s"]
    times = series["t_s"]
    if any(value is None for value in times):
        times = [index * bucket_s if value is None else value for index, value in enumerate(times)]
    points = measurement["points"] or []
    x_max = max([measurement["duration_s"] or 0, times[-1] + bucket_s,
                 *[point["end_s"] for point in points if point["end_s"] is not None]])
    plot_w = WIDTH - LEFT - RIGHT

    def x(seconds):
        return LEFT + max(0.0, min(seconds, x_max)) / x_max * plot_w

    centers = [x(t + bucket_s / 2) for t in times]
    out = []

    # The measuring points: a band each, a line at its start, its label above.
    for index, point in enumerate(points):
        start, end = point["start_s"], point["end_s"]
        if start is None:
            continue
        x0, x1 = x(start), x(end if end is not None else x_max)
        label = point["label"] or f"Punkt {index + 1}"
        out.append(f'<rect class="wm-span-{"ab"[index % 2]}" x="{_f(x0)}" y="{SPAN_TOP}" '
                   f'width="{_f(max(x1 - x0, 0))}" height="{AXIS_Y - SPAN_TOP}"/>')
        out.append(f'<line class="wm-bound" x1="{_f(x0)}" x2="{_f(x0)}" y1="{SPAN_TOP}" y2="{AXIS_Y}"/>')
        fits = int((x1 - x0 - 6) / 6.2)
        shown = label if len(label) <= fits else (label[:fits - 1] + "…" if fits >= 4 else "")
        out.append(f'<text class="wm-label" x="{_f(x0 + 3)}" y="{LABEL_Y}">{escape(shown)}'
                   f'<title>{escape(label)} ({clock(start)} – {clock(end)})</title></text>')

    # RTT: log scale from 1 ms.
    rtt_values = [value for value in series["rtt_max_ms"] + series["rtt_median_ms"] if value is not None]
    rtt_top = next((top for top in RTT_TOPS if top >= max(rtt_values, default=1)), RTT_TOPS[-1])
    span = math.log10(rtt_top)

    def y_rtt(ms):
        if ms is None:
            return None
        return RTT_TOP + RTT_H - math.log10(min(max(ms, 1), rtt_top)) / span * RTT_H

    out.append('<text class="wm-title" x="0" y="12">Antwortzeit RTT (ms, logarithmisch)</text>')
    for tick in (1, 3, 10, 30, 100, 300, 1000, 3000, 10000, 30000):
        if tick > rtt_top:
            break
        y = y_rtt(tick)
        out.append(f'<line class="wm-grid" x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{_f(y)}" y2="{_f(y)}"/>')
        out.append(f'<text x="{LEFT - 6}" y="{_f(y + 4)}" text-anchor="end">{num(tick)}</text>')
    medians = [y_rtt(value) for value in series["rtt_median_ms"]]
    maxima = [y_rtt(value) for value in series["rtt_max_ms"]]
    both = [m if m is not None and t is not None else None for m, t in zip(medians, maxima, strict=True)]
    for first, last in _runs(both):
        upper = [f"{_f(centers[i])},{_f(maxima[i])}" for i in range(first, last + 1)]
        lower = [f"{_f(centers[i])},{_f(medians[i])}" for i in range(last, first - 1, -1)]
        if first == last:
            upper = [f"{_f(centers[first] - 1)},{_f(maxima[first])}", f"{_f(centers[first] + 1)},{_f(maxima[first])}"]
            lower = [f"{_f(centers[first] + 1)},{_f(medians[first])}", f"{_f(centers[first] - 1)},{_f(medians[first])}"]
        out.append(f'<polygon class="wm-band" points="{" ".join(upper + lower)}"/>')
    out.append(f'<path class="wm-rtt" d="{_path(centers, medians)}"/>')

    # Loss: the share of the probes lost per bucket, as a bar in the strip.
    out.append(f'<text x="{LEFT - 6}" y="{STRIP_TOP + 10}" text-anchor="end">Verlust</text>')
    out.append(f'<rect class="wm-strip" x="{LEFT}" y="{STRIP_TOP}" width="{plot_w}" height="{STRIP_H}"/>')
    for index in range(n):
        sent, lost = series["sent"][index], series["lost"][index]
        if not sent or not lost or lost <= 0:
            continue
        x0 = x(times[index])
        width = max(x(times[index] + bucket_s) - x0, 1.5)
        height = STRIP_H * max(0.25, min(lost / sent, 1))
        out.append(f'<rect class="wm-loss" x="{_f(x0)}" y="{_f(STRIP_TOP + STRIP_H - height)}" '
                   f'width="{_f(width)}" height="{_f(height)}"/>')

    # RSSI: linear, with the app's thresholds.
    rssi_low, rssi_high = _minmax(series["rssi_dbm"])
    low = min(-90, math.floor((rssi_low if rssi_low is not None else -90) / 10) * 10)
    high = max(-30, math.ceil((rssi_high if rssi_high is not None else -30) / 10) * 10)

    def y_rssi(dbm):
        if dbm is None:
            return None
        return RSSI_TOP + RSSI_H - (min(max(dbm, low), high) - low) / (high - low) * RSSI_H

    out.append(f'<text class="wm-title" x="0" y="{RSSI_TITLE_Y}">WLAN-Signal RSSI (dBm)</text>')
    for tick in range(low, high + 1, 10 if high - low <= 80 else 20):
        y = y_rssi(tick)
        out.append(f'<line class="wm-grid" x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{_f(y)}" y2="{_f(y)}"/>')
        out.append(f'<text x="{LEFT - 6}" y="{_f(y + 4)}" text-anchor="end">{num(tick)}</text>')
    for threshold, name in RSSI_THRESHOLDS:
        y = y_rssi(threshold)
        out.append(f'<line class="wm-axis" x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{_f(y)}" y2="{_f(y)}"/>')
        out.append(f'<text x="{WIDTH - RIGHT - 2}" y="{_f(y - 3)}" text-anchor="end">{escape(name)} ab '
                   f'{num(threshold)}</text>')
    out.append(f'<path class="wm-rssi" d="{_path(centers, [y_rssi(value) for value in series["rssi_dbm"]])}"/>')

    # The time axis, shared.
    out.append(f'<line class="wm-axis" x1="{LEFT}" x2="{WIDTH - RIGHT}" y1="{AXIS_Y}" y2="{AXIS_Y}"/>')
    step = _nice_step(x_max)
    tick = 0.0
    while tick <= x_max + 1e-9:
        tx = x(tick)
        out.append(f'<line class="wm-axis" x1="{_f(tx)}" x2="{_f(tx)}" y1="{AXIS_Y}" y2="{AXIS_Y + 4}"/>')
        out.append(f'<text x="{_f(tx)}" y="{AXIS_Y + 16}" text-anchor="middle">{clock(tick)}</text>')
        tick += step

    # Hover: the values of a bucket (or a few) as the browser's tooltip.
    group = max(1, math.ceil(n / MAX_HOVER))
    for first in range(0, n, group):
        last = min(first + group, n) - 1
        x0, x1 = x(times[first]), x(times[last] + bucket_s)
        out.append(f'<rect class="wm-hit" x="{_f(x0)}" y="{STRIP_TOP}" width="{_f(max(x1 - x0, 1))}" '
                   f'height="{AXIS_Y - STRIP_TOP}"><title>{escape(_hover_title(series, times, first, last, bucket_s))}'
                   f'</title></rect>')

    legend = format_html_join("", '<span><span class="wm-key" style="{}"></span>{}</span>', LEGEND)
    svg = mark_safe(
        f'<svg class="wm-chart" viewBox="0 0 {WIDTH} {HEIGHT}" role="img" '
        f'aria-label="WLAN-Messung: Antwortzeit, Paketverlust und RSSI über die Zeit">{"".join(out)}</svg>'
    )
    return format_html('<style>{}</style><div class="wm-legend">{}</div>{}', mark_safe(CHART_STYLE), legend, svg)
