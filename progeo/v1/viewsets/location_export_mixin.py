"""LocationViewSet: a location's measurements as a CSV file and as a PDF report."""
import csv
from datetime import datetime

from django.http import HttpResponse
from rest_framework.decorators import action

from progeo.decorator import require_module_permissions
from progeo.helper.basics import RequestFailed, spreadsheet_safe_row
from progeo.helper.device_kinds import LEAK, kind_q
from progeo.helper.heatmap_frames import aligned_series, device_starts, sensor_values
from progeo.helper.location_access import is_staff_admin
from progeo.helper.project_dbs import location_db
from progeo.v1.models import ProgeoLocation, ProgeoMeasurement, ProgeoMeasurePoint
from progeo.v1.viewsets.location_common import lean
from progeo.v1.viewsets.noise_profiles_mixin import noise_view_of

# PDF report: the latest N measurements, and how many sensors fit a table's width.
PDF_MAX_ROWS = 200
PDF_SENSORS_PER_TABLE = 14


class LocationExportMixin:
    """The export actions of LocationViewSet (/v1/location/<pk>/export_csv/,
    export_pdf/). The location lookup (_location) is the viewset's."""

    @classmethod
    def _measurement_series(cls, location, account, db_name, request, limit=2000):
        """Shared by export_csv/export_pdf: the location's measurement
        points, the measurement timestamps (oldest first, the latest `limit`)
        and per sensor (= ProgeoMeasurePoint.sensor_order) a value series
        aligned with `timestamps` - None where a measurement has no value for
        that sensor."""
        time_from = request.query_params.get("from")
        time_to = request.query_params.get("to")
        if time_from:
            time_from = datetime.fromisoformat(time_from)
        if time_to:
            time_to = datetime.fromisoformat(time_to)

        points = list(
            ProgeoMeasurePoint.objects.using(db_name).filter(location=location).order_by("sensor_order")
        )
        # Leak devices only - climate sensors have no sensor values. A
        # climate-only object (smartex io) keeps its rows, as before.
        kind = None if location.project_type == ProgeoLocation.PROJECT_TYPE_CHOICES.SMARTEX_IO else LEAK
        queryset = ProgeoMeasurement.for_account(account, using=db_name, user=request.user).filter(
            kind_q(kind, "device__"), device__location=location
        )
        if time_from:
            queryset = queryset.filter(last_fetched__gte=time_from)
        if time_to:
            queryset = queryset.filter(last_fetched__lte=time_to)
        measurements = lean(queryset.order_by("-last_fetched", "-id")[:limit])[::-1]

        timestamps = [measurement.last_fetched for measurement in measurements]
        # By sensor_order (a device's pair 1 is its first_sensor_order); a
        # measurement of another device leaves the sensor empty.
        starts = device_starts(location, db_name, kind)
        series = aligned_series([sensor_values(measurement, starts) for measurement in measurements], carry=False)
        return points, timestamps, series

    @staticmethod
    def _sensor_columns(points, series):
        """[(sensor_number, header)] - one column per sensor that has data or
        a placed ProgeoMeasurePoint, in sensor order. Named after the measure
        point where one exists, otherwise just numbered ("Sensor 1", ...)."""
        names = {point.sensor_order: point.name for point in points}
        sensors = sorted(set(series) | set(names))
        return [(sensor, names.get(sensor) or f"Sensor {sensor}") for sensor in sensors]

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="export_csv", methods=["GET"])
    def export_csv(self, request, pk=None, *args, **kwargs):
        """CSV-Export (Analyse): one row per measurement timestamp, one
        column per measurement point, for the currently viewed range
        (optional ?from=&to=, ISO-8601 - same convention as get_heatmap_data)."""
        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        # Staff: ?raw=1 - the raw values instead of the cleaned ones.
        view, error = noise_view_of(request, location, db_name)
        if error:
            return error
        try:
            with view:
                points, timestamps, series = self._measurement_series(location, account, db_name, request)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "from/to must be ISO-8601 timestamps"})

        raw = is_staff_admin(request.user) and request.query_params.get("raw") in ("1", "true")
        response = HttpResponse(content_type="text/csv")
        response["Content-Disposition"] = (
            f'attachment; filename="{location.project_id or location.id}-messwerte{"-roh" if raw else ""}.csv"'
        )
        columns = self._sensor_columns(points, series)
        writer = csv.writer(response)
        writer.writerow(spreadsheet_safe_row(["timestamp"] + [header for _sensor, header in columns]))
        # One list per column (a placed sensor without data: all empty), read row by row.
        empty = [None] * len(timestamps)
        values_by_column = [series.get(sensor, empty) for sensor, _header in columns]
        for ts, *values in zip(timestamps, *values_by_column, strict=True):
            writer.writerow([ts.isoformat() if ts else "", *("" if value is None else value for value in values)])
        return response

    @staticmethod
    def _build_measurement_pdf(location, points, timestamps, series):
        """The PDF-Report: title + a measurement table, built with reportlab
        (the codebase's first PDF-generation dependency - pypdf, already in
        requirements.txt, only manipulates existing PDFs, it doesn't build
        one from scratch)."""
        from io import BytesIO

        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
        from reportlab.lib.units import mm
        from reportlab.platypus import (
            Paragraph,
            SimpleDocTemplate,
            Spacer,
            Table,
            TableStyle,
        )

        buffer = BytesIO()
        doc = SimpleDocTemplate(buffer, pagesize=landscape(A4), title="ProGeo Messbericht")
        styles = getSampleStyleSheet()
        header_style = ParagraphStyle(
            "SensorHeader", parent=styles["BodyText"], textColor=colors.white, fontSize=7, leading=8
        )
        elements = [
            Paragraph(
                f"Messbericht — Objekt {location.project_id or ''} · {location.name or ''}",
                styles["Title"],
            ),
            Spacer(1, 8 * mm),
        ]

        columns = LocationExportMixin._sensor_columns(points, series)
        # Cap rows so the PDF stays a reasonable size/generation time.
        row_indexes = range(max(0, len(timestamps) - PDF_MAX_ROWS), len(timestamps))
        if not columns:
            elements.append(Paragraph("Keine Messwerte im gewählten Zeitraum.", styles["Normal"]))

        # Many sensors don't fit one page width - split them into column
        # groups, each its own table with the timestamp column repeated.
        empty = [None] * len(timestamps)  # a placed sensor without data
        for start in range(0, len(columns), PDF_SENSORS_PER_TABLE):
            group = columns[start:start + PDF_SENSORS_PER_TABLE]
            rows = [["Zeitpunkt"] + [Paragraph(header, header_style) for _sensor, header in group]]
            values_by_column = [series.get(sensor, empty) for sensor, _header in group]
            for index in row_indexes:
                ts = timestamps[index]
                row = [ts.strftime("%d.%m.%Y %H:%M") if ts else "-"]
                for values in values_by_column:
                    value = values[index]
                    row.append("" if value is None else f"{value:.0f}")
                rows.append(row)

            table = Table(rows, repeatRows=1)
            table.setStyle(TableStyle([
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0B3659")),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTSIZE", (0, 0), (-1, -1), 7),
                ("ALIGN", (1, 1), (-1, -1), "RIGHT"),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#DCD7D8")),
            ]))
            elements.extend([table, Spacer(1, 6 * mm)])
        doc.build(elements)
        return buffer.getvalue()

    @require_module_permissions("module_locations_enabled", "module_measurements_enabled")
    @action(detail=True, url_path="export_pdf", methods=["GET"])
    def export_pdf(self, request, pk=None, *args, **kwargs):
        """PDF-Report (Analyse): a download of the measurement table, like
        export_csv (optional ?from=&to=, ISO-8601) - nothing is mailed."""
        location, account = self._location(request, pk)
        db_name = location_db(location, account)
        try:
            points, timestamps, series = self._measurement_series(location, account, db_name, request)
        except (TypeError, ValueError):
            return RequestFailed({"reason": "from/to must be ISO-8601 timestamps"})

        pdf_bytes = self._build_measurement_pdf(location, points, timestamps, series)
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = (
            f'attachment; filename="{location.project_id or location.id}-report.pdf"'
        )
        return response
